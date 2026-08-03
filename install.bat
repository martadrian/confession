@echo off
echo.
echo === Installing dependencies ===
echo.
"C:\Program Files\nodejs\npm.cmd" install
if %ERRORLEVEL% NEQ 0 (
    echo.
    echo [ERROR] npm install failed.
    pause
    exit /b 1
)
echo.
echo [OK] Done. Run start.bat to launch the server.
pause
