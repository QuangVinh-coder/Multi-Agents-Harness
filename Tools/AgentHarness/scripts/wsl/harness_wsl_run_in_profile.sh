#!/usr/bin/env bash
# Trinh khoi chay agy co lap trong WSL cho Multi-Agents-Harness (RSK-09 / POL-03).
# Chay dung binary agy chinh thuc cua user Linux, khong dung TUI scraping va khong fallback sang Windows.
set -euo pipefail

if [[ $# -lt 1 ]]; then
  echo "ERROR_ANTIGRAVITY_WSL_COMMAND_REQUIRED" >&2
  exit 64
fi

COMMAND_NAME="$1"
shift

if [[ "${COMMAND_NAME}" != "agy" ]]; then
  echo "ERROR_ANTIGRAVITY_WSL_BINARY_NOT_ALLOWED" >&2
  exit 65
fi

export PATH="${HOME}/.local/bin:/usr/local/bin:/usr/bin:/bin:${PATH:-}"

AGY_BINARY="$(command -v agy || true)"
if [[ -z "${AGY_BINARY}" || ! -x "${AGY_BINARY}" ]]; then
  echo "ERROR_ANTIGRAVITY_WSL_BINARY_MISSING" >&2
  exit 66
fi

# Chan moi duong dan binary Windows (/mnt/c/...) de bao dam co lap tuyet doi trong WSL.
case "${AGY_BINARY}" in
  /mnt/*)
    echo "ERROR_ANTIGRAVITY_WSL_WINDOWS_FALLBACK_FORBIDDEN" >&2
    exit 67
    ;;
esac

exec "${AGY_BINARY}" "$@"
