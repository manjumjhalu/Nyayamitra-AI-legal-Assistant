# Stops NyayaMitra services by port (API 4000, web dev 5173, AI 8000, NER 8010, MongoDB 27017).
# Ollama is left running (other apps may use it); add -Ollama to stop it too.
param([switch]$Ollama)
$ports = @(4000, 5173, 8000, 8010)
foreach ($p in $ports) {
  Get-NetTCPConnection -LocalPort $p -State Listen -ErrorAction SilentlyContinue | ForEach-Object {
    Stop-Process -Id $_.OwningProcess -Force -ErrorAction SilentlyContinue
    Write-Host "stopped :$p (pid $($_.OwningProcess))"
  }
}
# MongoDB: ask for a clean shutdown so the WiredTiger journal is flushed
$m = Get-NetTCPConnection -LocalPort 27017 -State Listen -ErrorAction SilentlyContinue
if ($m) {
  Stop-Process -Id $m.OwningProcess -ErrorAction SilentlyContinue  # graceful (CTRL_CLOSE) first
  Start-Sleep 3
  if (Get-Process -Id $m.OwningProcess -ErrorAction SilentlyContinue) { Stop-Process -Id $m.OwningProcess -Force }
  Write-Host "stopped :27017 MongoDB"
}
if ($Ollama) { Get-Process ollama* -ErrorAction SilentlyContinue | Stop-Process -Force; Write-Host "stopped Ollama" }
