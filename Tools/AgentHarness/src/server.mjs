/**
 * Điểm khởi chạy Agent Harness từ CLI. Mỗi thư mục dữ liệu có một tiến trình giữ khóa.
 * Nạp chính sách model và dựng máy chủ HTTP khi chưa có phiên Harness đang chạy.
 */
import { createHash } from 'node:crypto';
import fileSystem from 'node:fs';
import os from 'node:os';
import filePath from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createHttpHarnessServer, readHarnessTransportSecurity } from './controllers/hypertext_transfer_protocol_controller.mjs';
import { resolveHarnessDataDirectory } from './core/data_directory_resolver.mjs';
import { createFileSystemError } from './core/safe_file_system_operation.mjs';
import { acquireSingleInstanceLock, defaultInstancePorts, listenOnDynamicPort } from './core/instance_lock.mjs';
import { BUNDLED_DEFAULT_POLICY } from './core/model_policy.mjs';
import { detectProjectVersionControl } from './core/version_control_adapter.mjs';

const appRoot = fileURLToPath(new URL('../', import.meta.url));
const possibleToolsDir = filePath.dirname(filePath.resolve(appRoot));
const defaultRepoRoot = filePath.basename(possibleToolsDir) === 'Tools' && filePath.basename(filePath.resolve(appRoot)) === 'AgentHarness'
  ? filePath.dirname(possibleToolsDir)
  : appRoot;

/** Trả thư mục dữ liệu từ HARNESS_DATA_DIR hoặc thư mục mặc định trong temp. */
function runtimeDataDir() {
  return process.env.HARNESS_DATA_DIR || filePath.join(os.tmpdir(), 'AgentHarness_RuntimeData');
}

/**
 * Dựng máy chủ cho kiểm thử hoặc ứng dụng nhúng. Bên gọi tự chọn cổng và đóng máy chủ khi xong.
 * @param [options.repoRoot] Thư mục dự án được mở ban đầu.
 * @param [options.dataDir] Thư mục lưu SQLite và dữ liệu Harness.
 * @param [options.certificatePath] Đường dẫn chứng thư PEM cho cả hai listener.
 * @param [options.privateKeyPath] Đường dẫn khóa PEM tương ứng với chứng thư.
 * @param [options.remoteTokenLifetimeMilliseconds] Hạn token Remote, mặc định 12 giờ, tối đa 24 giờ.
 * @returns Máy chủ HTTP, engine và hàm close để dọn tài nguyên.
 */
export function createHarnessServer({ repoRoot = defaultRepoRoot, dataDir = runtimeDataDir(), ...options } = {}, health) {
  return createHttpHarnessServer({ ...options, repoRoot, dataDir }, health);
}

/** Quản lý tệp default-model-policy.json có kiểm SHA-256 để tự nâng cấp khi chưa bị Owner chỉnh tay, tách khỏi tệp override riêng. */
function resolveUpgradeableDefaultPolicyPath(dataDirectory) {
  fileSystem.mkdirSync(dataDirectory, { recursive: true });
  const ownerOverridePolicyPath = filePath.join(dataDirectory, 'owner-model-policy-override.json');
  if (fileSystem.existsSync(ownerOverridePolicyPath)) {
    return ownerOverridePolicyPath;
  }
  const fallbackPolicyPath = filePath.join(dataDirectory, 'default-model-policy.json');
  const bundledHashMarkerPath = filePath.join(dataDirectory, 'default-model-policy.sha256');
  const bundledContent = JSON.stringify(BUNDLED_DEFAULT_POLICY, null, 2) + '\n';
  const bundledSha256 = createHash('sha256').update(bundledContent, 'utf8').digest('hex');

  if (!fileSystem.existsSync(fallbackPolicyPath)) {
    try {
      fileSystem.writeFileSync(fallbackPolicyPath, bundledContent, { encoding: 'utf8', flag: 'wx' });
      fileSystem.writeFileSync(bundledHashMarkerPath, `${bundledSha256}\n`, 'utf8');
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
    return fallbackPolicyPath;
  }

  const existingContent = fileSystem.readFileSync(fallbackPolicyPath, 'utf8');
  const existingSha256 = createHash('sha256').update(existingContent, 'utf8').digest('hex');
  const recordedBundledSha256 = fileSystem.existsSync(bundledHashMarkerPath)
    ? fileSystem.readFileSync(bundledHashMarkerPath, 'utf8').trim()
    : '';
  // Tự nâng cấp khi bản hiện tại khớp hash bản mặc định cũ (chưa chỉnh tay) nhưng bản gói mới đã thay đổi.
  if (existingSha256 !== bundledSha256 && (!recordedBundledSha256 || existingSha256 === recordedBundledSha256)) {
    const temporaryPolicyPath = `${fallbackPolicyPath}.${process.pid}.tmp`;
    fileSystem.writeFileSync(temporaryPolicyPath, bundledContent, 'utf8');
    fileSystem.renameSync(temporaryPolicyPath, fallbackPolicyPath);
    fileSystem.writeFileSync(bundledHashMarkerPath, `${bundledSha256}\n`, 'utf8');
  } else if (!recordedBundledSha256 && existingSha256 === bundledSha256) {
    fileSystem.writeFileSync(bundledHashMarkerPath, `${bundledSha256}\n`, 'utf8');
  }
  return fallbackPolicyPath;
}

// Xác định cấu hình điều phối: dùng model-policy.json của dự án, hoặc default-model-policy có tự nâng cấp / override của Owner.
function productionOrchestration(projectPath, dataDir) {
  const configured = process.env.HARNESS_M32_CONFIG;
  const policyPath = filePath.join(projectPath, '.agents', 'config', 'model-policy.json');
  if (!configured) {
    const resolvedPolicyPath = fileSystem.existsSync(policyPath)
      ? policyPath
      : resolveUpgradeableDefaultPolicyPath(dataDir);
    const defaultProfilesDir = filePath.join(dataDir, 'profiles');
    fileSystem.mkdirSync(defaultProfilesDir, { recursive: true });
    return {
      policyPath: resolvedPolicyPath, brokerDir: filePath.join(dataDir, 'broker'), authRoots: [defaultProfilesDir],
      workspaceAllowlist: { mode: 'SCOPED_PROJECT_ROOT', allowlist: [] },
    };
  }
  try {
    if (!filePath.isAbsolute(configured)) throw createFileSystemError('ERR_MODEL_POLICY_INVALID');
    const settings = JSON.parse(fileSystem.readFileSync(configured, 'utf8'));
    if (!settings || typeof settings !== 'object' || Array.isArray(settings) ||
      settings.policyPath !== undefined && !filePath.isAbsolute(settings.policyPath)) throw createFileSystemError('ERR_MODEL_POLICY_INVALID');
    return {
      policyPath: settings.policyPath ?? policyPath, brokerDir: settings.brokerDir ?? filePath.join(dataDir, 'broker'),
      authRoots: settings.authRoots, executables: settings.executables, customProviders: settings.customProviders,
      customAllowlist: settings.customAllowlist,
      workspaceAllowlist: settings.workspaceAllowlist ?? { mode: 'SCOPED_PROJECT_ROOT', allowlist: [] },
      candidateAllowlist: settings.candidateAllowlist, companyBindings: settings.companyBindings, taskScopes: settings.taskScopes,
      antigravityWindowsSubsystemProfiles: settings.antigravityWindowsSubsystemProfiles,
    };
  } catch (cause) {
    throw createFileSystemError('ERR_MODEL_POLICY_INVALID', {}, cause);
  }
}

/**
 * Đưa cổng HARNESS_PORT hoặc PORT lên đầu danh sách cổng thử.
 * @returns Cổng đã chọn trước các cổng mặc định còn lại, hoặc danh sách mặc định nếu chưa cấu hình.
 * @throws ERR_INSTANCE_INVALID_PORT nếu giá trị cấu hình không phải cổng hợp lệ.
 */
function preferredPorts() {
  const override = process.env.HARNESS_PORT ?? process.env.PORT;
  if (override === undefined) return defaultInstancePorts;
  const port = Number(override);
  if (!/^\d+$/.test(override) || !Number.isInteger(port) || port > 65535) {
    throw createFileSystemError('ERR_INSTANCE_INVALID_PORT');
  }
  return [port, ...defaultInstancePorts.filter((candidate) => candidate !== port)];
}

// In URL đang lắng nghe và tự mở trình duyệt trên Windows khi bật HARNESS_OPEN_BROWSER=1.
// Truyền tham số dạng mảng với shell: false để chặn chèn lệnh qua URL.
function announce(url) {
  console.log(`Agent Harness ${url}`);
  if (process.platform !== 'win32' || process.env.HARNESS_OPEN_BROWSER !== '1') return;
  /** Ghi lỗi khi Windows không mở được URL trong trình duyệt. */
  const report = (error) => console.error('ERR_INSTANCE_BROWSER_OPEN', error.code ?? error.message);
  try {
    const browser = spawn('rundll32.exe', ['url.dll,FileProtocolHandler', url], {
      shell: false, windowsHide: true, detached: true, stdio: 'ignore',
    });
    browser.once('error', report);
    browser.unref();
  } catch (error) {
    report(error);
  }
}

// Vòng đời CLI chính: giữ khóa 1 phiên duy nhất, mở cổng động và dọn dẹp 1 lần khi nhận Ctrl+C/SIGTERM.
async function runCli() {
  let handle;
  let app;
  let shouldStop = false;
  let isReady = false;
  let closing;
  /** Ghi lỗi khởi chạy hoặc dừng server và đánh dấu tiến trình thoát với mã lỗi. */
  const report = (error) => {
    console.error(error);
    process.exitCode = 1;
  };
  /**
   * Dừng server một lần, gỡ listener và nhả khóa nếu tiến trình đã tạo instance.
   * @returns Promise dùng chung cho mọi lần gọi shutdown.
   */
  const shutdown = () => {
    closing ??= (async () => {
      process.off('SIGINT', stop);
      process.off('SIGTERM', stop);
      try {
        if (app) {
          const closed = app.close();
          app.server.closeAllConnections();
          await closed;
        }
      } finally {
        app?.server.off('error', onError);
        if (handle?.mode === 'NEW_INSTANCE') await handle.release();
      }
    })();
    return closing;
  };
  /** Ghi nhận yêu cầu dừng và đóng server ngay nếu khởi chạy đã hoàn tất. */
  const stop = () => {
    shouldStop = true;
    if (isReady) shutdown().catch(report);
  };
  /** Báo lỗi server rồi đi cùng đường dọn dẹp như tín hiệu dừng. */
  const onError = (error) => {
    report(error);
    stop();
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  try {
    // Kiểm cặp TLS trước khi tái sử dụng phiên đang chạy hoặc xin khóa để mở listener.
    readHarnessTransportSecurity();
    const ports = preferredPorts();
    let projectPath = null;
    if (defaultRepoRoot !== appRoot) {
      // Cây nguồn có thể nằm trong checkout Git. Bản Portable cần chờ Owner chọn dự án.
      projectPath = detectProjectVersionControl(defaultRepoRoot).root;
      if (projectPath == null && fileSystem.existsSync(filePath.join(defaultRepoRoot, 'AGENTS.md'))) {
        projectPath = defaultRepoRoot;
      }
      projectPath ??= null;
    }
    const { dataDir } = resolveHarnessDataDirectory({ appDir: appRoot, projectPath, mode: 'production' });
    handle = await acquireSingleInstanceLock({ dataDir, preferredPorts: ports });
    if (shouldStop) return;
    if (handle.mode === 'EXISTING_INSTANCE') {
      announce(handle.url);
      return;
    }
    const { pid, instanceId } = handle;
    const isPortablePackage = fileSystem.existsSync(filePath.join(appRoot, '.portable'));
    // Khi chạy trực tiếp từ mã nguồn Windows, tự biên dịch windows_m4_guard.exe nếu thiếu để chat/worker chạy ngay.
    if (process.platform === 'win32' && !isPortablePackage && defaultRepoRoot !== appRoot) {
      const scriptsDirectory = filePath.join(appRoot, 'scripts');
      const guardExecutablePath = filePath.join(scriptsDirectory, 'windows_m4_guard.exe');
      const guardSourcePath = filePath.join(scriptsDirectory, 'windows_m4_guard.c');
      const needsGuardCompile = fileSystem.existsSync(guardSourcePath) && (
        !fileSystem.existsSync(guardExecutablePath) ||
        fileSystem.statSync(guardExecutablePath).mtimeMs < fileSystem.statSync(guardSourcePath).mtimeMs
      );
      if (needsGuardCompile) {
        try {
          const { ensureWindowsGuardExecutable } = await import('../scripts/package_windows.mjs');
          ensureWindowsGuardExecutable(scriptsDirectory);
        } catch (error) {
          console.error('WARN_WINDOWS_M4_GUARD_BUILD_SKIPPED:', error?.message ?? String(error));
        }
      }
    }
    const repoRoot = projectPath ?? defaultRepoRoot;
    const m32 = productionOrchestration(repoRoot, handle.dataDir);
    app = createHarnessServer({ repoRoot, dataDir: handle.dataDir, m32 },
      { ok: true, service: 'agent-harness', pid, instanceId });
    const binding = await listenOnDynamicPort(app.server, { ports: handle.ports });
    app.server.on('error', onError);
    if (shouldStop) return;
    await handle.publish(binding);
    if (shouldStop) return;
    announce(binding.url);
    isReady = true;
  } catch (error) {
    report(error);
  } finally {
    if (!isReady) await shutdown().catch(report);
  }
}

// Chỉ chạy server khi file được gọi trực tiếp bằng Node, tránh tự mở cổng khi file test import vào.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await runCli();
}
