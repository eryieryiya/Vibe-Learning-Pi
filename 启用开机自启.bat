@echo off
rem 双击运行：把 Vibe-Pi 加进开机启动（只创建快捷方式，不装服务）
chcp 65001 >nul
setlocal
set TARGET=%~dp0start.bat
set STARTUP=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup
powershell -NoProfile -Command ^
  "$W = New-Object -ComObject WScript.Shell; $s = $W.CreateShortcut('%STARTUP%\Vibe-Pi.lnk'); $s.TargetPath = '%TARGET%'; $s.WorkingDirectory = '%~dp0'; $s.WindowStyle = 7; $s.Description = 'Vibe-Pi 开机自启'; $s.Save()"
if exist "%STARTUP%\Vibe-Pi.lnk" (
  echo 已加入开机启动：%STARTUP%\Vibe-Pi.lnk
) else (
  echo 创建失败，请手动把 start.bat 的快捷方式放进 shell:startup
)
timeout /t 3 >nul
