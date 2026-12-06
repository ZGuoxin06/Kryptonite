@echo off
chcp 65001 >nul
cd /d "%~dp0"
title 捏捏星球桌面版

set "GAME=%~dp0dist\Kryptonite\Kryptonite.exe"
if not exist "%GAME%" (
    echo [错误] 没有找到桌面版程序：
    echo %GAME%
    echo.
    echo 请先同步打包桌面版，或确认 dist\Kryptonite 目录完整。
    pause
    exit /b 1
)

echo 正在启动捏捏星球桌面版...
start "" "%GAME%"
exit /b 0
