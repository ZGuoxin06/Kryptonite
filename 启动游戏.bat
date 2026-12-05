@echo off
chcp 65001 >nul
cd /d "%~dp0"
title 捏捏星球启动器

where node >nul 2>nul
if errorlevel 1 (
    echo [错误] 没有找到 Node.js，请先安装：https://nodejs.org
    pause
    exit /b 1
)

netstat -ano | findstr "LISTENING" | findstr ":5173" >nul
if not errorlevel 1 (
    echo 服务已经在运行，正在打开浏览器...
    start "" "http://localhost:5173"
    timeout /t 1 >nul
    exit /b 0
)

echo 正在启动捏捏星球...
start "Kryptonite 服务窗口（关闭即停止）" /min /D "%~dp0" cmd /k "node server.mjs 5173"
timeout /t 2 >nul
start "" "http://localhost:5173"
echo 已启动。关闭「Kryptonite 服务窗口」即可停止服务。
timeout /t 3 >nul
exit /b 0
