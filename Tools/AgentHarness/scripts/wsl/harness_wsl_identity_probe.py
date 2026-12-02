#!/usr/bin/env python3
"""
Xac minh danh tinh tai khoan Antigravity trong WSL bang SHA-256 (RSK-09 / POL-03).
Uu tien doc metadata da xac thuc chinh thuc cua user Linux hien tai, khong luu hay in raw OAuth token
va khong in email tho ra stdout. Chi tra JSON chua `identity_digest` va `source`.
"""
import hashlib
import json
import os
import pathlib
import re
import sys

EMAIL_PATTERN = re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}")


def sha256_email(raw_email: str) -> str:
    return hashlib.sha256(raw_email.strip().lower().encode("utf-8")).hexdigest()


def read_declared_identity_metadata() -> dict | None:
    home_directory = pathlib.Path.home()
    candidates = [
        home_directory / ".local" / "state" / "harness-wsl-pilot" / "verified-account.json",
        home_directory / ".gemini" / "antigravity" / "account_metadata.json",
    ]
    for candidate_path in candidates:
        if not candidate_path.is_file():
            continue
        try:
            payload = json.loads(candidate_path.read_text(encoding="utf-8"))
        except Exception:
            continue
        digest = payload.get("identity_digest")
        if isinstance(digest, str) and re.fullmatch(r"[a-f0-9]{64}", digest):
            return {"identity_digest": digest, "source": candidate_path.name}
        email_value = payload.get("email")
        if isinstance(email_value, str) and EMAIL_PATTERN.fullmatch(email_value.strip()):
            return {"identity_digest": sha256_email(email_value), "source": candidate_path.name}
    return None


def main() -> int:
    metadata = read_declared_identity_metadata()
    if metadata is None:
        sys.stderr.write("ERROR_ANTIGRAVITY_WSL_IDENTITY_METADATA_MISSING\n")
        return 78
    sys.stdout.write(json.dumps(metadata) + "\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
