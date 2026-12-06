@echo off
chcp 65001 >nul
cd /d "%~dp0desktop-pet"
title Kryptonite 桌宠

where node >nul 2>nul
if errorlevel 1 (
    echo [错误] 没有找到 Node.js，请先安装：https://nodejs.org
    pause
    exit /b 1
)

if not exist "node_modules\electron\dist\electron.exe" (
    echo 首次启动，正在安装桌宠依赖...
    call npm install
    if errorlevel 1 (
        echo [错误] 依赖安装失败，请检查网络后重试。
        pause
        exit /b 1
    )
)

echo 正在启动桌面桌宠...
start "" "node_modules\electron\dist\electron.exe" .
exit /b 0
