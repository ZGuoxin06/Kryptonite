@echo off
chcp 65001 >nul
set "ELECTRON_RUN_AS_NODE="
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

if not exist "node_modules\electron\dist\electron.exe" (
    echo 依赖包已安装，但 Electron 程序文件缺失，正在从镜像补装...
    set "ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/"
    node "node_modules\electron\install.js"
    if errorlevel 1 (
        echo [错误] Electron 程序下载失败，请检查网络后重试。
        pause
        exit /b 1
    )
)

if not exist "node_modules\electron\dist\electron.exe" (
    echo [错误] 仍然找不到 Electron 程序，请删除 desktop-pet\node_modules 后重试。
    pause
    exit /b 1
)

echo 正在启动桌面桌宠...
start "" "node_modules\electron\dist\electron.exe" .
exit /b 0
