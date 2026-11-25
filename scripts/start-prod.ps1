# Production-mode start on this machine: builds the frontend and API, then runs every service with no
# dev servers or auto-reload. The API serves the web build on one port (default 4000).
# Usage:  powershell -ExecutionPolicy Bypass -File scripts\start-prod.ps1 [-SkipBuild] [-Lan]
#   -Lan  binds the API to 0.0.0.0 so other machines on your network can reach it. Put HTTPS in front
#         (see docs/DEPLOYMENT.md) before exposing it beyond a trusted LAN.
param([switch]$SkipBuild, [switch]$Lan)
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$logs = Join-Path $root "data\logs"
New-Item -ItemType Directory -Force $logs, (Join-Path $root "data\db") | Out-Null

function Wait-Port([int]$port, [string]$name, [int]$timeout = 120) {
  $t = 0
  while (-not (Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue)) {
    Start-Sleep 1; $t++
    if ($t -ge $timeout) { throw "$name did not start on port $port (see data\logs)" }
  }
  Write-Host "  ok  $name :$port"
}

if (-not $SkipBuild) {
  Write-Host "Building web + API..."
  npm --prefix "$root\apps\web" run build | Out-Null
  npm --prefix "$root\apps\api" run build | Out-Null
}

Write-Host "Starting services..."
if (-not (Get-NetTCPConnection -LocalPort 27017 -State Listen -ErrorAction SilentlyContinue)) {
  Start-Process "$root\tools\mongodb\bin\mongod.exe" -WindowStyle Hidden -ArgumentList "--dbpath `"$root\data\db`" --bind_ip 127.0.0.1 --port 27017 --logpath `"$logs\mongod.log`" --logappend"
}
Wait-Port 27017 "MongoDB"
if (-not (Get-NetTCPConnection -LocalPort 11434 -State Listen -ErrorAction SilentlyContinue)) {
  Start-Process "$env:LOCALAPPDATA\Programs\Ollama\ollama.exe" -ArgumentList "serve" -WindowStyle Hidden
}
Wait-Port 11434 "Ollama"

$env:HF_HUB_DISABLE_SYMLINKS_WARNING = "1"
$env:PADDLE_PDX_DISABLE_MODEL_SOURCE_CHECK = "True"
Start-Process "$root\services\ner\.venv\Scripts\python.exe" -WindowStyle Hidden -WorkingDirectory "$root\services\ner" `
  -ArgumentList "-m uvicorn server:app --host 127.0.0.1 --port 8010 --timeout-keep-alive 30" -RedirectStandardOutput "$logs\ner.out.log" -RedirectStandardError "$logs\ner.log"
Start-Process "$root\services\ai\.venv\Scripts\python.exe" -WindowStyle Hidden -WorkingDirectory "$root\services\ai" `
  -ArgumentList "-m uvicorn app.main:app --host 127.0.0.1 --port 8000 --timeout-keep-alive 30" -RedirectStandardOutput "$logs\ai.out.log" -RedirectStandardError "$logs\ai.log"
Wait-Port 8010 "Legal NER"
Wait-Port 8000 "AI service"

$env:NODE_ENV = "production"
$env:SERVE_WEB = "1"
if ($Lan) { $env:API_HOST = "0.0.0.0" }
Start-Process node -WindowStyle Hidden -WorkingDirectory "$root\apps\api" -ArgumentList "dist/server.js" `
  -RedirectStandardOutput "$logs\api.out.log" -RedirectStandardError "$logs\api.log"
Wait-Port 4000 "API + web"
Write-Host "`nNyayaMitra is running: http://localhost:4000   (health: http://localhost:4000/api/health)"
Write-Host "Stop everything with: powershell -ExecutionPolicy Bypass -File scripts\stop.ps1"
