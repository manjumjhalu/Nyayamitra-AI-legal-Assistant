@echo off
setlocal EnableExtensions
title NyayaMitra 2.0 - AI Model Evaluation
chcp 65001 >nul
cd /d "%~dp0.."
set "ROOT=%CD%"
set "PY=%ROOT%\services\ai\.venv\Scripts\python.exe"
set "PYTHONIOENCODING=utf-8"

echo ================================================================================
echo   NyayaMitra 2.0 - One-click AI Model Evaluation
echo ================================================================================
echo.

rem ---- mode: argument QUICK/FULL, otherwise ask (QUICK after 10 s) -------------
set "MODE=%~1"
if /i "%MODE%"=="QUICK" set "MODE=quick"
if /i "%MODE%"=="FULL"  set "MODE=full"
if /i not "%MODE%"=="quick" if /i not "%MODE%"=="full" (
  echo   [1] QUICK mode  - subset of every benchmark, about 5-10 minutes
  echo   [2] FULL mode   - complete benchmarks, about 15-30 minutes
  choice /C 12 /T 10 /D 1 /N /M "  Select 1 or 2 (QUICK in 10 s): "
  if errorlevel 2 (set "MODE=full") else (set "MODE=quick")
)
echo.
echo   Mode: %MODE%
echo.

rem ---- step 2: Python virtual environment ---------------------------------------
echo [setup] Activating the AI Python environment
if not exist "%PY%" (
  echo   The AI environment services\ai\.venv was not found.
  echo   Run start-nyayamitra.bat once ^(it installs everything^), then run this again.
  goto :fail
)
if exist "%ROOT%\services\ai\.venv\Scripts\activate.bat" call "%ROOT%\services\ai\.venv\Scripts\activate.bat"
"%PY%" --version

rem ---- step 3: small dependencies (never models) --------------------------------
echo [setup] Checking evaluation dependencies
"%PY%" -c "import openpyxl, reportlab, sklearn, psutil, pymongo, chromadb, sentence_transformers, transformers, torch" 2>nul
if errorlevel 1 (
  echo   Some report/metric libraries are missing - installing them ^(small packages only, no models^)
  where uv >nul 2>nul
  if errorlevel 1 (
    "%PY%" -m pip install openpyxl reportlab scikit-learn psutil pymongo
  ) else (
    uv sync --project "%ROOT%\services\ai" --extra dev --extra paddle
  )
  "%PY%" -c "import openpyxl, reportlab, sklearn, psutil, pymongo" || goto :fail
)
echo   OK

rem ---- steps 4-5: services and installed models ---------------------------------
echo [setup] Checking Ollama and the NyayaMitra services
powershell -NoProfile -Command "if ((Test-NetConnection 127.0.0.1 -Port 8000 -WarningAction SilentlyContinue -InformationLevel Quiet)) { exit 0 } else { exit 1 }" >nul 2>nul
if errorlevel 1 (
  echo   AI service is not running - starting the NyayaMitra stack ^(no browser^)
  powershell -NoProfile -ExecutionPolicy Bypass -File "%ROOT%\scripts\launch.ps1" -NoBrowser
  if errorlevel 1 echo   Stack start reported a problem - components that need it will be marked accordingly.
) else (
  echo   AI service running on port 8000
)
where ollama >nul 2>nul && (echo   Installed Ollama models: & ollama list) || echo   Ollama CLI not found - LLM evaluation will report it.
echo.

rem ---- steps 6-15: evaluate, compute metrics, write reports, summary ------------
"%PY%" "%ROOT%\evaluation\run_evaluation.py" --mode %MODE%
set "RC=%ERRORLEVEL%"
echo.
if not "%RC%"=="0" (
  echo Evaluation finished with report errors - see evaluation\logs\evaluation.log
) else (
  echo Evaluation complete. Reports in evaluation\reports\
)
echo   evaluation_results.json   evaluation_matrix.xlsx
echo   evaluation_dashboard.html evaluation_report.pdf
if /i not "%NM_EVAL_NOPAUSE%"=="1" pause
exit /b %RC%

:fail
echo.
echo Evaluation could not start. See the messages above.
if /i not "%NM_EVAL_NOPAUSE%"=="1" pause
exit /b 1
