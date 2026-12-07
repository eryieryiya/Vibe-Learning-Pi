@echo off
chcp 65001 >nul
setlocal
set PORT=8770
echo 正在关闭占用 %PORT% 端口的 Vibe-Pi ...
for /f "tokens=5" %%p in ('netstat -ano ^| findstr ":%PORT%" ^| findstr "LISTENING"') do (
  echo   kill PID %%p
  taskkill /PID %%p /F >nul 2>&1
)
echo 完成。
ping -n 4 127.0.0.1 >nul
