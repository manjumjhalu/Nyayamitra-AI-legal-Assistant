@echo off
title NyayaMitra 2.0 - requirements check
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\launch.ps1" -CheckOnly
pause
