#!/usr/bin/env python3
"""
Doc Gmail va goi (plan_tier) cua tai khoan Antigravity trong WSL2 thong qua hook statusLine chinh thuc cua agy.
Tuan thu POL-02 (khong mo hay doc tep OAuth) va POL-03 (chan tuyet doi binary /mnt/* hoac .exe/MZ).
"""
import fcntl
import json
import os
import pathlib
import pty
import select
import signal
import struct
import sys
import tempfile
import termios
import time

MAX_WAIT_SECONDS = 13.0


def resolve_linux_antigravity_binary() -> str | None:
    candidates = [
        pathlib.Path.home() / ".local" / "bin" / "agy",
        pathlib.Path("/usr/local/bin/agy"),
        pathlib.Path("/usr/bin/agy"),
    ]
    for candidate in candidates:
        try:
            resolved = candidate.resolve(strict=True)
            resolved_text = str(resolved)
            if resolved_text.startswith("/mnt/") or resolved_text.lower().endswith(".exe"):
                continue
            if not os.access(resolved_text, os.X_OK):
                continue
            with open(resolved_text, "rb") as binary_handle:
                if binary_handle.read(2) == b"MZ":
                    continue
            return resolved_text
        except Exception:
            continue
    return None


def main() -> int:
    antigravity_binary = resolve_linux_antigravity_binary()
    if not antigravity_binary:
        sys.stdout.write(json.dumps({"ok": False, "reason": "AGY_NOT_FOUND"}) + "\n")
        return 0

    with tempfile.TemporaryDirectory() as temporary_directory:
        output_file = pathlib.Path(temporary_directory) / "status_identity.json"
        hook_file = pathlib.Path(temporary_directory) / "capture_hook.py"
        hook_file.write_text(
            "#!/usr/bin/python3\n"
            "import json, pathlib, sys\n"
            "payload = json.load(sys.stdin)\n"
            "email_value = payload.get('email')\n"
            "plan_value = payload.get('plan_tier')\n"
            "if isinstance(email_value, str) or isinstance(plan_value, str):\n"
            "    pathlib.Path(sys.argv[1]).write_text(\n"
            "        json.dumps({'email': email_value, 'plan_tier': plan_value}), encoding='utf-8'\n"
            "    )\n",
            encoding="utf-8",
        )
        os.chmod(hook_file, 0o700)
        settings_file = pathlib.Path(temporary_directory) / "settings.json"
        settings_file.write_text(
            json.dumps(
                {
                    "colorScheme": "tokyo night",
                    "statusLine": {
                        "type": "command",
                        "command": f"{hook_file} {output_file}",
                        "enabled": True,
                    },
                }
            ),
            encoding="utf-8",
        )

        os.environ["TERM"] = "xterm-256color"
        child_pid, channel_fd = pty.fork()
        if child_pid == 0:
            os.execv(antigravity_binary, [antigravity_binary, "--settings", str(settings_file)])

        fcntl.ioctl(channel_fd, termios.TIOCSWINSZ, struct.pack("HHHH", 43, 148, 0, 0))
        deadline = time.monotonic() + MAX_WAIT_SECONDS
        terminal_buffer = b""
        accepted_theme = False
        try:
            while time.monotonic() < deadline:
                if output_file.exists():
                    try:
                        captured = json.loads(output_file.read_text(encoding="utf-8"))
                        if captured.get("email") and captured.get("plan_tier"):
                            break
                    except Exception:
                        pass
                if not select.select([channel_fd], [], [], 0.25)[0]:
                    continue
                try:
                    terminal_buffer = (terminal_buffer + os.read(channel_fd, 65536))[-200000:]
                except OSError:
                    break
                if not accepted_theme and b"tokyo night" in terminal_buffer.lower():
                    os.write(channel_fd, b"\r")
                    accepted_theme = True
        finally:
            try:
                os.kill(child_pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            try:
                os.close(channel_fd)
            except OSError:
                pass
            try:
                os.waitpid(child_pid, 0)
            except ChildProcessError:
                pass

        if output_file.exists():
            try:
                captured = json.loads(output_file.read_text(encoding="utf-8"))
                email_text = captured.get("email")
                plan_text = captured.get("plan_tier")
                sys.stdout.write(
                    json.dumps(
                        {
                            "ok": bool(email_text),
                            "email": email_text.strip() if isinstance(email_text, str) and "@" in email_text else None,
                            "plan_tier": plan_text.strip() if isinstance(plan_text, str) and plan_text.strip() else None,
                        }
                    )
                    + "\n"
                )
                return 0
            except Exception:
                pass

    sys.stdout.write(json.dumps({"ok": False, "reason": "NO_ACCOUNT_OR_SIGN_IN_REQUIRED"}) + "\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
