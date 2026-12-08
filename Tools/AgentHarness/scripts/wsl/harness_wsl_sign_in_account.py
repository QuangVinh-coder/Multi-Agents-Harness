#!/usr/bin/env python3
"""Điều khiển màn hình OAuth của CLI agy trong Linux và chỉ trả sự kiện đã lọc."""

from contextlib import contextmanager
import errno
import fcntl
import json
import os
from pathlib import Path
import pty
import pwd
import re
import select
import signal
import stat
import struct
import sys
import termios
import time


SESSION_FILES = (
    (".gemini", "antigravity-cli", "antigravity-oauth-token"),
    (".config", "antigravity", "credential-user-scope"),
    (".local", "state", "harness-wsl-pilot", "verified-account.json"),
    (".gemini", "antigravity", "account_metadata.json"),
)
CREDENTIAL_SCOPE = SESSION_FILES[1]
DIRECTORY_FLAGS = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
TERMINAL_CONTROL = re.compile(rb"\x1b\[[0-?]*[ -/]*[@-~]")
GOOGLE_OAUTH_URL = re.compile(
    rb"https://accounts\.google\.com/o/oauth2/[A-Za-z0-9._~:/?#\[\]@!$&'()*+,;=%-]+(?=[\s\x00-\x1f\x7f])"
)
AUTHORIZATION_CODE = re.compile(r"[A-Za-z0-9._~+/=\-]{1,2048}")
MAXIMUM_WAIT_SECONDS = 290


def linux_home() -> Path:
    """Lấy home từ user do WSL chọn và loại đường dẫn chuyển hướng sang nơi khác."""
    home = Path(pwd.getpwuid(os.getuid()).pw_dir)
    if not home.is_absolute() or home == Path("/") or home.is_relative_to("/mnt"):
        raise ValueError("Invalid home")
    if home.resolve(strict=True) != home:
        raise ValueError("Redirected home")
    return home


@contextmanager
def open_session_parent(home: Path, relative_path: tuple[str, ...]):
    """Giữ descriptor của thư mục cha để stat hoặc unlink tên cuối mà không theo symlink."""
    descriptor = os.open(home, DIRECTORY_FLAGS)
    try:
        for component in relative_path[:-1]:
            child_descriptor = os.open(component, DIRECTORY_FLAGS, dir_fd=descriptor)
            os.close(descriptor)
            descriptor = child_descriptor
        yield descriptor
    finally:
        os.close(descriptor)


def sign_out(home: Path) -> int:
    """Gỡ phiên agy do Owner chọn. Tệp đã thiếu được xem là đã gỡ."""
    # Kiểm tra đường dẫn cha trước khi gỡ để báo lỗi nếu một cấu hình đang chuyển hướng.
    for relative_path in SESSION_FILES:
        try:
            with open_session_parent(home, relative_path) as directory:
                information = os.stat(relative_path[-1], dir_fd=directory, follow_symlinks=False)
                if stat.S_ISDIR(information.st_mode):
                    return 1
        except FileNotFoundError:
            continue
    for relative_path in SESSION_FILES:
        try:
            with open_session_parent(home, relative_path) as directory:
                os.unlink(relative_path[-1], dir_fd=directory)
        except FileNotFoundError:
            continue
    return 0


def session_file_stamp(home: Path, relative_path: tuple[str, ...]) -> tuple[int, int, int] | None:
    """Chỉ lấy metadata của tệp phiên thông thường, không mở tệp hoặc theo symlink."""
    try:
        with open_session_parent(home, relative_path) as directory:
            information = os.stat(relative_path[-1], dir_fd=directory, follow_symlinks=False)
        if stat.S_ISREG(information.st_mode) and information.st_size > 0:
            return information.st_ino, information.st_mtime_ns, information.st_ctime_ns
    except FileNotFoundError:
        pass
    return None


def credential_scope_stamp(home: Path) -> tuple[int, int, int] | None:
    """Đọc dấu phạm vi mà agy tạo sau khi hoàn tất thiết lập."""
    return session_file_stamp(home, CREDENTIAL_SCOPE)


def oauth_token_stamp(home: Path) -> tuple[int, int, int] | None:
    """Đối chiếu dấu thay đổi của tệp OAuth mà không đọc nội dung."""
    return session_file_stamp(home, SESSION_FILES[0])


def antigravity_executable(home: Path) -> Path | None:
    """Chọn agy trong Linux và chặn file Windows kể cả khi đã đổi tên hoặc đi qua symlink."""
    for candidate in (home / ".local/bin/agy", Path("/usr/local/bin/agy"), Path("/usr/bin/agy")):
        try:
            resolved = candidate.resolve(strict=True)
            if resolved.is_relative_to("/mnt") or resolved.suffix.lower() == ".exe":
                continue
            if not resolved.is_file() or not os.access(resolved, os.X_OK):
                continue
            with resolved.open("rb") as executable:
                if executable.read(2) != b"MZ":
                    return resolved
        except (OSError, RuntimeError):
            continue
    return None


def publish(event: str, **fields) -> None:
    """Chỉ in sự kiện có cấu trúc. Mọi nội dung PTY còn lại kết thúc trong Linux."""
    print(json.dumps({"event": event, **fields}), flush=True)


def abort_sign_in(_signal_number, _frame) -> None:
    """Chạy finally của helper trước khi thoát khi WSL hoặc Owner yêu cầu dừng."""
    raise SystemExit(1)


def sign_in(home: Path, executable: Path) -> int:
    """Chọn Google OAuth, gửi mã và tiếp tục onboarding cho tới khi xác nhận phiên."""
    child_identifier, terminal = pty.fork()
    if child_identifier == 0:
        environment = dict(os.environ, HOME=str(home), TERM="xterm-256color",
                           PATH=f"{home}/.local/bin:/usr/local/bin:/usr/bin:/bin", BROWSER="/bin/false")
        try:
            os.execve(executable, [str(executable)], environment)
        finally:
            os._exit(1)

    try:
        for stop_signal in (signal.SIGTERM, signal.SIGINT, signal.SIGHUP):
            signal.signal(stop_signal, abort_sign_in)
        fcntl.ioctl(terminal, termios.TIOCSWINSZ, struct.pack("HHHH", 40, 1000, 0, 0))
        deadline = time.monotonic() + MAXIMUM_WAIT_SECONDS
        terminal_output = b""
        pending_input = b""
        selected_theme = False
        accepted_terms = False
        trusted_workspace = False
        selected_login = False
        exposed_url = False
        submitted_code = False
        previous_scope = None
        previous_token = None
        while time.monotonic() < deadline:
            if submitted_code:
                current_scope = credential_scope_stamp(home)
                if current_scope is not None and current_scope != previous_scope:
                    publish("completed")
                    return 0
            readable, _, _ = select.select([terminal, sys.stdin.fileno()], [], [], 0.2)
            if sys.stdin.fileno() in readable:
                incoming = os.read(sys.stdin.fileno(), 4096)
                if not incoming:
                    return 1
                pending_input += incoming
                if len(pending_input) > 4096 or submitted_code:
                    return 1
                if b"\n" in pending_input:
                    if not exposed_url:
                        return 1
                    message = json.loads(pending_input)
                    code = message.get("code") if isinstance(message, dict) else None
                    if not isinstance(code, str) or not AUTHORIZATION_CODE.fullmatch(code):
                        return 1
                    previous_scope = credential_scope_stamp(home)
                    previous_token = oauth_token_stamp(home)
                    os.write(terminal, code.encode("ascii") + b"\r")
                    pending_input = b""
                    submitted_code = True
            if terminal not in readable:
                continue
            try:
                output = os.read(terminal, 16384)
            except OSError as error:
                if error.errno != errno.EIO:
                    raise
                output = b""
            if not output:
                if submitted_code:
                    current_scope = credential_scope_stamp(home)
                    if current_scope is not None and current_scope != previous_scope:
                        publish("completed")
                        return 0
                    # Chỉ dùng dấu OAuth dự phòng khi PTY đã đóng. agy có thể ghi token trước các bước còn lại.
                    current_token = oauth_token_stamp(home)
                    if current_token is not None and current_token != previous_token:
                        publish("completed")
                        return 0
                return 1
            terminal_output = (terminal_output + output)[-65536:]
            visible = TERMINAL_CONTROL.sub(b"", terminal_output)
            prompt = visible.lower()
            if not selected_login and not submitted_code and b"select login method" in prompt:
                os.write(terminal, b"\r")
                selected_login = True
            if not selected_theme and (b"tokyo night" in prompt or b"choose your color scheme" in prompt):
                os.write(terminal, b"\r")
                selected_theme = True
            if not accepted_terms and b"terms of service" in prompt and b"[done]" in prompt:
                os.write(terminal, b"\x1b[B\r")
                accepted_terms = True
            if not trusted_workspace and b"do you trust the contents of this project" in prompt:
                os.write(terminal, b"\r")
                trusted_workspace = True
            if not exposed_url:
                link = GOOGLE_OAUTH_URL.search(visible)
                if link:
                    publish("auth_url", url=link.group().decode("ascii"))
                    exposed_url = True
        return 1
    finally:
        try:
            os.killpg(child_identifier, signal.SIGKILL)
        except ProcessLookupError:
            try:
                os.kill(child_identifier, signal.SIGKILL)
            except ProcessLookupError:
                pass
        os.close(terminal)
        os.waitpid(child_identifier, 0)


def main() -> int:
    """Chạy một thao tác trong Linux. Lỗi nội bộ chỉ xuất hiện dưới dạng exit code."""
    try:
        home = linux_home()
        if sys.argv[1:] == ["--sign-out"]:
            return sign_out(home)
        if sys.argv[1:]:
            return 1
        executable = antigravity_executable(home)
        return sign_in(home, executable) if executable else 1
    except (OSError, ValueError, KeyError, RuntimeError):
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
