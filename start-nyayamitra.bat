@echo off
title NyayaMitra 2.0
cd /d "%~dp0"
echo Starting NyayaMitra 2.0 - checking requirements first...
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\launch.ps1" %*
if errorlevel 1 (
  echo.
  echo Startup did not complete. Read the messages above.
  pause
  exit /b 1
)
echo.
echo You can close this window. NyayaMitra keeps running in the background.
pause
