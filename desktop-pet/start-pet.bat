@echo off
cd /d "%~dp0"
set "ELECTRON_RUN_AS_NODE="
if not exist "node_modules\electron\dist\electron.exe" (
    echo [错误] 缺少 Electron 程序文件，请先在 desktop-pet 目录运行 npm install，
    echo 或双击项目根目录的「启动桌宠.bat」自动安装依赖。
    pause
    exit /b 1
)
start "" "node_modules\electron\dist\electron.exe" .