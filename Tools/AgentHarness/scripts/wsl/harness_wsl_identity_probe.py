#!/usr/bin/env python3
"""
Xac minh danh tinh tai khoan Antigravity trong WSL bang SHA-256 (RSK-09 / POL-02 / POL-03).
Uu tien doc metadata da xac thuc chinh thuc cua user Linux hien tai, khong luu hay in raw OAuth token
va khong in email tho ra stdout. Chi tra JSON chua `identity_digest` va `source`.
Moi duong doc tep metadata deu kiem tra O_NOFOLLOW, fstat va samestat tren descriptor truoc byte doc dau tien.
"""
import hashlib
import json
import os
import pathlib
import re
import stat
import sys

EMAIL_PATTERN = re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}")
CREDENTIAL_USER_SCOPE_PATTERN = re.compile(r"[A-Za-z0-9._-]{8,128}")
MAX_SCOPE_BYTES = 256
MAX_METADATA_JSON_BYTES = 8192


def sha256_email(raw_email: str) -> str:
    return hashlib.sha256(raw_email.strip().lower().encode("utf-8")).hexdigest()


def collect_forbidden_oauth_stats(
    home_directory: pathlib.Path,
) -> tuple[os.stat_result | None, list[os.stat_result] | None]:
    oauth_token_path = home_directory / ".gemini" / "antigravity-cli" / "antigravity-oauth-token"
    regular_oauth_stat = None
    forbidden_stats: list[os.stat_result] = []
    try:
        oauth_lstat = os.lstat(oauth_token_path)
    except (FileNotFoundError, NotADirectoryError):
        # Tep OAuth thuc su vang mat -> khong co inode OAuth can chan.
        return None, []
    except OSError:
        # PermissionError / loi I/O khi tra danh tinh OAuth -> fail-closed truoc khi doc bat ky metadata nao.
        return None, None

    forbidden_stats.append(oauth_lstat)
    if stat.S_ISREG(oauth_lstat.st_mode) and oauth_lstat.st_size > 0:
        regular_oauth_stat = oauth_lstat
    elif stat.S_ISLNK(oauth_lstat.st_mode):
        try:
            forbidden_stats.append(os.stat(oauth_token_path))
        except (FileNotFoundError, NotADirectoryError):
            pass
        except OSError:
            return None, None
    return regular_oauth_stat, forbidden_stats


def read_non_oauth_regular_file(
    target_path: pathlib.Path,
    forbidden_stats: list[os.stat_result],
    max_bytes: int,
) -> str | None:
    file_descriptor = None
    try:
        target_lstat = os.lstat(target_path)
        if stat.S_ISLNK(target_lstat.st_mode) or not stat.S_ISREG(target_lstat.st_mode):
            return None
        open_flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0)
        file_descriptor = os.open(target_path, open_flags)
        # Kiem tra danh tinh tep ngay tren descriptor da mo (chan ca symlink lan hardlink tro toi tep OAuth) truoc khi doc byte dau tien.
        target_stat = os.fstat(file_descriptor)
        if (
            not stat.S_ISREG(target_stat.st_mode)
            or any(os.path.samestat(forbidden, target_stat) for forbidden in forbidden_stats)
            or target_stat.st_size <= 0
            or target_stat.st_size > max_bytes
        ):
            return None
        raw_bytes = os.read(file_descriptor, max_bytes + 1)
        if len(raw_bytes) > max_bytes:
            return None
        return raw_bytes.decode("utf-8")
    except Exception:
        return None
    finally:
        if file_descriptor is not None:
            try:
                os.close(file_descriptor)
            except Exception:
                pass


def read_agy_cli_user_scope_identity(
    home_directory: pathlib.Path,
    regular_oauth_stat: os.stat_result | None,
    forbidden_stats: list[os.stat_result],
) -> dict | None:
    if regular_oauth_stat is None:
        return None
    scope_path = home_directory / ".config" / "antigravity" / "credential-user-scope"
    raw_content = read_non_oauth_regular_file(scope_path, forbidden_stats, MAX_SCOPE_BYTES)
    if raw_content is None:
        return None
    raw_scope = raw_content.strip()
    if not CREDENTIAL_USER_SCOPE_PATTERN.fullmatch(raw_scope):
        return None
    digest = hashlib.sha256(f"agy-credential-user-scope:{raw_scope}".encode("utf-8")).hexdigest()
    return {"identity_digest": digest, "source": scope_path.name}


def read_declared_identity_metadata() -> dict | None:
    home_directory = pathlib.Path.home()
    regular_oauth_stat, forbidden_stats = collect_forbidden_oauth_stats(home_directory)
    if forbidden_stats is None:
        return None
    candidates = [
        home_directory / ".local" / "state" / "harness-wsl-pilot" / "verified-account.json",
        home_directory / ".gemini" / "antigravity" / "account_metadata.json",
    ]
    for candidate_path in candidates:
        raw_json = read_non_oauth_regular_file(candidate_path, forbidden_stats, MAX_METADATA_JSON_BYTES)
        if raw_json is None:
            continue
        try:
            payload = json.loads(raw_json)
        except Exception:
            continue
        if not isinstance(payload, dict):
            continue
        digest = payload.get("identity_digest")
        if isinstance(digest, str) and re.fullmatch(r"[a-f0-9]{64}", digest):
            return {"identity_digest": digest, "source": candidate_path.name}
        email_value = payload.get("email")
        if isinstance(email_value, str) and EMAIL_PATTERN.fullmatch(email_value.strip()):
            return {"identity_digest": sha256_email(email_value), "source": candidate_path.name}
    return read_agy_cli_user_scope_identity(home_directory, regular_oauth_stat, forbidden_stats)


def main() -> int:
    metadata = read_declared_identity_metadata()
    if metadata is None:
        sys.stderr.write("ERROR_ANTIGRAVITY_WSL_IDENTITY_METADATA_MISSING\n")
        return 78
    sys.stdout.write(json.dumps(metadata) + "\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
