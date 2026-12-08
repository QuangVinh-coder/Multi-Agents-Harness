#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::io::{BufRead, BufReader, Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{mpsc, Mutex};
use std::time::{Duration, Instant};
use tauri::webview::NewWindowResponse;
use tauri::{Manager, RunEvent, WebviewWindowBuilder, Window};

#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x08000000;

const DEFAULT_PORTS: [u16; 10] = [4790, 4791, 4792, 4793, 4794, 4795, 4796, 4797, 4798, 4799];

struct BackendProcessState {
    child: Mutex<Option<Child>>,
}

impl BackendProcessState {
    fn terminate(&self) {
        if let Ok(mut guard) = self.child.lock() {
            if let Some(mut child) = guard.take() {
                let _ = child.kill();
                let _ = child.wait();
            }
        }
    }
}

#[tauri::command]
fn window_minimize(window: Window) -> Result<(), String> {
    window.minimize().map_err(|error| error.to_string())
}

#[tauri::command]
fn window_toggle_maximize(window: Window) -> Result<(), String> {
    if window.is_maximized().map_err(|error| error.to_string())? {
        window.unmaximize().map_err(|error| error.to_string())
    } else {
        window.maximize().map_err(|error| error.to_string())
    }
}

#[tauri::command]
fn window_close(window: Window) -> Result<(), String> {
    window.close().map_err(|error| error.to_string())
}

#[tauri::command]
fn window_start_dragging(window: Window) -> Result<(), String> {
    window.start_dragging().map_err(|error| error.to_string())
}

fn is_external_http_url(url: &tauri::Url) -> bool {
    if url.scheme() != "http" && url.scheme() != "https" {
        return false;
    }
    !matches!(url.host_str(), Some("127.0.0.1") | Some("localhost") | Some("::1"))
}

fn open_in_system_browser(raw_url: &str) -> Result<(), String> {
    if !raw_url.starts_with("https://") && !raw_url.starts_with("http://") {
        return Err("Chỉ hỗ trợ mở liên kết HTTP/HTTPS".to_string());
    }
    #[cfg(windows)]
    {
        Command::new("rundll32.exe")
            .args(["url.dll,FileProtocolHandler", raw_url])
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map_err(|error| format!("Không mở được trình duyệt: {error}"))?;
        return Ok(());
    }
    #[cfg(not(windows))]
    {
        Err("Mở liên kết ngoài chỉ hỗ trợ trên Windows".to_string())
    }
}

#[tauri::command]
fn open_external_url(url: String) -> Result<(), String> {
    open_in_system_browser(&url)
}

fn check_harness_health(port: u16) -> bool {
    let address: SocketAddr = format!("127.0.0.1:{port}").parse().expect("valid loopback address");
    let Ok(mut stream) = TcpStream::connect_timeout(&address, Duration::from_millis(180)) else {
        return false;
    };
    let _ = stream.set_read_timeout(Some(Duration::from_millis(300)));
    let _ = stream.set_write_timeout(Some(Duration::from_millis(300)));
    let request = format!(
        "GET /api/health HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n"
    );
    if stream.write_all(request.as_bytes()).is_err() {
        return false;
    }
    let mut response = String::new();
    if stream.read_to_string(&mut response).is_err() {
        return false;
    }
    response.contains("\"service\":\"agent-harness\"") || response.contains("\"service\": \"agent-harness\"")
}

fn find_running_harness_url() -> Option<String> {
    for port in DEFAULT_PORTS {
        if check_harness_health(port) {
            return Some(format!("http://127.0.0.1:{port}/"));
        }
    }
    None
}

fn resolve_server_script_path() -> Option<PathBuf> {
    if let Ok(explicit_path) = std::env::var("HARNESS_SERVER_SCRIPT") {
        let candidate = PathBuf::from(explicit_path);
        if candidate.is_file() {
            return Some(candidate);
        }
    }

    if let Ok(exe_path) = std::env::current_exe() {
        let mut cursor: Option<&Path> = exe_path.parent();
        for _ in 0..8 {
            if let Some(directory) = cursor {
                let direct = directory.join("src").join("server.mjs");
                if direct.is_file() {
                    return Some(direct);
                }
                let workspace = directory.join("Tools").join("AgentHarness").join("src").join("server.mjs");
                if workspace.is_file() {
                    return Some(workspace);
                }
                cursor = directory.parent();
            }
        }
    }

    let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let from_manifest = manifest_dir.join("..").join("..").join("src").join("server.mjs");
    if from_manifest.is_file() {
        return Some(from_manifest);
    }
    None
}

fn spawn_harness_backend() -> Result<(Option<Child>, String), String> {
    if let Some(existing_url) = find_running_harness_url() {
        return Ok((None, existing_url));
    }

    let server_script = resolve_server_script_path()
        .ok_or_else(|| "Không tìm thấy Tools/AgentHarness/src/server.mjs".to_string())?;
    let working_dir = server_script
        .parent()
        .and_then(|parent| parent.parent())
        .unwrap_or_else(|| Path::new("."));

    let mut command = Command::new("node");
    command
        .arg(&server_script)
        .current_dir(working_dir)
        .env("HARNESS_OPEN_BROWSER", "0")
        .stdout(Stdio::piped())
        .stderr(Stdio::null());

    #[cfg(windows)]
    {
        command.creation_flags(CREATE_NO_WINDOW);
    }

    let mut child = command
        .spawn()
        .map_err(|error| format!("Không khởi chạy được Node.js backend: {error}"))?;

    let (sender, receiver) = mpsc::channel::<String>();
    if let Some(stdout) = child.stdout.take() {
        std::thread::spawn(move || {
            let reader = BufReader::new(stdout);
            for line in reader.lines().map_while(Result::ok) {
                if let Some(url_part) = line.strip_prefix("Agent Harness ") {
                    let normalized = if url_part.trim().ends_with('/') {
                        url_part.trim().to_string()
                    } else {
                        format!("{}/", url_part.trim())
                    };
                    let _ = sender.send(normalized);
                    break;
                }
            }
        });
    }

    let deadline = Instant::now() + Duration::from_secs(12);
    while Instant::now() < deadline {
        if let Ok(announced_url) = receiver.recv_timeout(Duration::from_millis(120)) {
            return Ok((Some(child), announced_url));
        }
        if let Some(existing_url) = find_running_harness_url() {
            return Ok((Some(child), existing_url));
        }
        if let Ok(Some(status)) = child.try_wait() {
            return Err(format!("Node.js backend thoát sớm với mã {status}"));
        }
    }

    let _ = child.kill();
    Err("Hết thời gian chờ Node.js backend sẵn sàng".to_string())
}

fn main() {
    let app = tauri::Builder::default()
        .manage(BackendProcessState {
            child: Mutex::new(None),
        })
        .invoke_handler(tauri::generate_handler![
            window_minimize,
            window_toggle_maximize,
            window_close,
            window_start_dragging,
            open_external_url
        ])
        .setup(|app| {
            let window_config = app
                .config()
                .app
                .windows
                .first()
                .cloned()
                .expect("missing main window config");
            let main_window = WebviewWindowBuilder::from_config(app.handle(), &window_config)?
                .on_navigation(|url| {
                    if is_external_http_url(url) {
                        let _ = open_in_system_browser(url.as_str());
                        return false;
                    }
                    true
                })
                .on_new_window(|url, _features| {
                    if is_external_http_url(&url) {
                        let _ = open_in_system_browser(url.as_str());
                    }
                    NewWindowResponse::Deny
                })
                .build()?;
            match spawn_harness_backend() {
                Ok((child_option, server_url)) => {
                    if let Some(child) = child_option {
                        let state = app.state::<BackendProcessState>();
                        let lock_result = state.child.lock();
                        if let Ok(mut guard) = lock_result {
                            *guard = Some(child);
                        }
                    }
                    if let Ok(parsed_url) = server_url.parse() {
                        let _ = main_window.navigate(parsed_url);
                    }
                }
                Err(message) => {
                    eprintln!("TAURI_BACKEND_START_ERROR: {message}");
                }
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building Multi-Agents Harness desktop");

    app.run(|app_handle, event| {
        if matches!(event, RunEvent::Exit | RunEvent::ExitRequested { .. }) {
            let state = app_handle.state::<BackendProcessState>();
            state.terminate();
        }
    });
}
