@echo off
setlocal DisableDelayedExpansion
cd /d "%~dp0" || exit /b 1

set "PYEXE=%~dp0python\python.exe"
if not exist "%PYEXE%" set "PYEXE=python"
"%PYEXE%" -c "import sys; sys.exit(sys.version_info < (3, 10))" >nul 2>&1
if errorlevel 1 (
    echo [ERROR] Python 3.10+ is required. Install Python and run the dependency installer.
    pause
    exit /b 1
)
"%PYEXE%" -c "import fastapi, uvicorn, websockets, requests, pydantic, python_multipart, httpx, PIL"
if errorlevel 1 (
    echo [ERROR] Missing dependencies. Run the dependency installer first.
    pause
    exit /b 1
)

rem Use uncommon port 38080 by default; override via APP_PORT if needed.
rem main.py reads the same APP_PORT variable, so both stay in sync.
if not defined APP_PORT set "APP_PORT=38080"

powershell -NoProfile -Command "$port = 0; if ($env:APP_PORT -notmatch '^[0-9]{1,5}$' -or -not [int]::TryParse($env:APP_PORT, [ref]$port) -or $port -lt 1 -or $port -gt 65535) { exit 2 }; if ([System.Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners().Port -contains $port) { exit 1 }"
if errorlevel 2 (
    echo [ERROR] APP_PORT must be an integer between 1 and 65535.
    pause
    exit /b 1
)
if errorlevel 1 (
    echo.
    echo [ERROR] Port %APP_PORT% is already in use.
    echo         Close the current listener or set APP_PORT to another port.
    pause
    exit /b 1
)

echo Starting ComfyUI-API-Modelscope...
echo Visit: http://127.0.0.1:%APP_PORT%/
echo Press Ctrl+C to stop.
echo.

start /b cmd /c "timeout /t 3 /nobreak >nul && start http://127.0.0.1:%APP_PORT%/"
"%PYEXE%" main.py
set "EXIT_CODE=%ERRORLEVEL%"

echo.
echo Server stopped.
pause
exit /b %EXIT_CODE%
