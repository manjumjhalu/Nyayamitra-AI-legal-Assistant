@echo off
title Stop NyayaMitra 2.0
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\stop.ps1" %*
echo.
echo NyayaMitra has been stopped.
pause
