# Portable MongoDB (no admin rights, no Windows service). Data lives in data\db.
# Usage:  powershell -ExecutionPolicy Bypass -File scripts\setup-mongodb.ps1
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$version = "9.0.8"
$tools = Join-Path $root "tools"
$dest = Join-Path $tools "mongodb"
New-Item -ItemType Directory -Force $tools | Out-Null
if (-not (Test-Path (Join-Path $dest "bin\mongod.exe"))) {
    $zip = Join-Path $tools "mongodb-$version.zip"
    if (-not (Test-Path $zip)) {
        Write-Host "Downloading MongoDB $version from fastdl.mongodb.org ..."
        curl.exe -L --fail -o "$zip.part" "https://fastdl.mongodb.org/windows/mongodb-windows-x86_64-$version.zip"
        Move-Item "$zip.part" $zip
    }
    $tmp = Join-Path $tools "mongodb-extract"
    if (Test-Path $tmp) { Remove-Item -Recurse -Force $tmp }
    Expand-Archive $zip -DestinationPath $tmp
    $inner = Get-ChildItem $tmp -Directory | Select-Object -First 1
    if (Test-Path $dest) { Remove-Item -Recurse -Force $dest }
    Move-Item $inner.FullName $dest
    Remove-Item -Recurse -Force $tmp
    Remove-Item $zip
}
New-Item -ItemType Directory -Force (Join-Path $root "data\db") | Out-Null
& (Join-Path $dest "bin\mongod.exe") --version | Select-Object -First 1
