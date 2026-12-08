param(
    [switch]$Web,
    [int]$DaemonPort = 3101,
    [int]$WebPort = 5173,
    [string]$DataDir = $(Join-Path $env:LOCALAPPDATA "Multi-Agents-Harness-Dev")
)

$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent $PSScriptRoot
$BackendDir = Join-Path $RepoRoot "backend"
$FrontendDir = Join-Path $RepoRoot "frontend"
$DaemonExe = Join-Path $RepoRoot "ao-spike.exe"

New-Item -ItemType Directory -Force -Path $DataDir | Out-Null

# POL-02: Disable Antigravity account polling by default during Milestone 1.
if (-not $env:HARNESS_ENABLE_AGY_ACCOUNTS) {
    $env:HARNESS_ENABLE_AGY_ACCOUNTS = "0"
}

$env:AO_DATA_DIR = $DataDir
$env:GOTOOLCHAIN = "auto"

if ($Web) {
    if (-not (Test-Path $DaemonExe)) {
        Write-Host "Building ao-spike.exe..."
        Push-Location $BackendDir
        try {
            go build -o $DaemonExe ./cmd/ao
            if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
        } finally {
            Pop-Location
        }
    }
    $env:AO_PORT = "$DaemonPort"
    $env:AO_ALLOWED_ORIGINS = "http://127.0.0.1:$WebPort,http://localhost:$WebPort"
    $env:AO_DEV_API_TARGET = "http://127.0.0.1:$DaemonPort"
    $env:VITE_AO_API_BASE_URL = "http://127.0.0.1:$DaemonPort"

    Write-Host "Starting Go daemon on http://127.0.0.1:$DaemonPort (AO_DATA_DIR=$DataDir)..."
    $daemonProc = Start-Process -FilePath $DaemonExe -ArgumentList @("serve") -PassThru -NoNewWindow
    try {
        $ready = $false
        for ($i = 0; $i -lt 40; $i++) {
            try {
                $resp = Invoke-WebRequest -Uri "http://127.0.0.1:$DaemonPort/healthz" -UseBasicParsing -TimeoutSec 2
                if ($resp.StatusCode -eq 200) { $ready = $true; break }
            } catch {}
            Start-Sleep -Milliseconds 250
        }
        if (-not $ready) {
            throw "Go daemon did not become healthy on port $DaemonPort"
        }

        Write-Host "Starting Vite renderer on http://127.0.0.1:$WebPort..."
        Push-Location $FrontendDir
        try {
            npm run dev:web -- --host 127.0.0.1 --port $WebPort
        } finally {
            Pop-Location
        }
    } finally {
        if ($daemonProc -and -not $daemonProc.HasExited) {
            Stop-Process -Id $daemonProc.Id -Force
        }
    }
} else {
    Remove-Item Env:AO_DEV_DAEMON_REUSE -ErrorAction SilentlyContinue
    Write-Host "Starting Multi-Agents-Harness Electron app (AO_DATA_DIR=$DataDir)..."
    Push-Location $FrontendDir
    try {
        npm run dev
    } finally {
        Pop-Location
    }
}
