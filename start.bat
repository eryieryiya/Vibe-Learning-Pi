@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
set PORT=8770
set URL=http://127.0.0.1:%PORT%/

rem already running? then just open the browser
netstat -an | findstr ":%PORT%" | findstr "LISTENING" >nul 2>&1
if not errorlevel 1 goto running

echo 正在启动 Vibe-Pi ...
start "" "%URL%"
python server.py
if errorlevel 1 (
  echo.
  echo 启动失败：确认已装 Python 与 pi
  pause
)
exit /b 0

:running
echo Vibe-Pi 已在运行，直接打开浏览器。
start "" "%URL%"
ping -n 3 127.0.0.1 >nul
exit /b 0
