# Starts the full NyayaMitra stack in separate windows (MongoDB, Ollama, NER, AI service, API, web).
# Usage:  powershell -ExecutionPolicy Bypass -File scripts\dev.ps1
$root = Split-Path -Parent $PSScriptRoot
New-Item -ItemType Directory -Force "$root\data\logs","$root\data\db" | Out-Null

if (-not (Get-NetTCPConnection -LocalPort 27017 -State Listen -ErrorAction SilentlyContinue)) {
  Start-Process "$root\tools\mongodb\bin\mongod.exe" -ArgumentList "--dbpath `"$root\data\db`" --bind_ip 127.0.0.1 --port 27017 --logpath `"$root\data\logs\mongod.log`" --logappend" -WindowStyle Hidden
}
if (-not (Get-NetTCPConnection -LocalPort 11434 -State Listen -ErrorAction SilentlyContinue)) {
  Start-Process "$env:LOCALAPPDATA\Programs\Ollama\ollama.exe" -ArgumentList "serve" -WindowStyle Hidden
}
$env:HF_HUB_DISABLE_SYMLINKS_WARNING = "1"
Start-Process powershell -ArgumentList "-NoExit","-Command","Set-Location '$root\services\ner'; .venv\Scripts\python -m uvicorn server:app --host 127.0.0.1 --port 8010"
Start-Process powershell -ArgumentList "-NoExit","-Command","Set-Location '$root\services\ai'; .venv\Scripts\python -m uvicorn app.main:app --host 127.0.0.1 --port 8000 --timeout-keep-alive 30"
Start-Process powershell -ArgumentList "-NoExit","-Command","Set-Location '$root\apps\api'; npm run dev"
Start-Process powershell -ArgumentList "-NoExit","-Command","Set-Location '$root\apps\web'; npm run dev"
Write-Host "Starting… open http://localhost:5173 in ~20 s"
