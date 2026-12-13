@echo off
REM Opens a free public HTTPS link (Cloudflare quick tunnel) to NyayaMitra running on this laptop (port 4000).
REM Start NyayaMitra first with the launcher. Look below for the line with https://....trycloudflare.com
REM and open that link on any phone. Keep this window open; closing it ends the link. The link changes every run.
cd /d "%~dp0"
if not exist "tools\cloudflared\cloudflared.exe" (
  echo cloudflared.exe not found in tools\cloudflared\
  pause
  exit /b 1
)
"tools\cloudflared\cloudflared.exe" tunnel --no-autoupdate --url http://localhost:4000
pause
