# Consistent backup of all NyayaMitra state: MongoDB data files, encrypted document storage, ChromaDB
# vectors and the .env (which holds the storage encryption key: without it the originals are unreadable).
# Services are stopped during the copy so the files are consistent, then restarted if -Restart is given.
# Usage:  powershell -ExecutionPolicy Bypass -File scripts\backup.ps1 [-Dest D:\Backups] [-Restart]
param([string]$Dest = "", [switch]$Restart)
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
if (-not $Dest) { $Dest = Join-Path $root "backups" }
$stamp = Get-Date -Format "yyyyMMdd-HHmmss"
$target = Join-Path $Dest "nyayamitra-$stamp"
New-Item -ItemType Directory -Force $target | Out-Null

& "$PSScriptRoot\stop.ps1"
Start-Sleep 2
foreach ($d in "data\db", "data\storage", "data\chroma") {
  $src = Join-Path $root $d
  if (Test-Path $src) { robocopy $src (Join-Path $target $d) /E /NFL /NDL /NJH /NJS /R:2 /W:2 | Out-Null }
}
Copy-Item (Join-Path $root ".env") (Join-Path $target ".env")
$zip = "$target.zip"
Compress-Archive -Path "$target\*" -DestinationPath $zip
Remove-Item -Recurse -Force $target
Write-Host "Backup written: $zip"
Write-Host "IMPORTANT: this archive contains the encryption key (.env) and case files. Store it encrypted/offline."
if ($Restart) { & "$PSScriptRoot\start-prod.ps1" -SkipBuild }
