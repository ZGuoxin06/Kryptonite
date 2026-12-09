@echo off
chcp 65001 >nul
cd /d "%~dp0"
title 捏捏星球 · 局域网分享

where node >nul 2>nul
if errorlevel 1 goto no_node

set PORT=5173

netstat -ano | findstr "LISTENING" | findstr ":%PORT%" >nul
if errorlevel 1 goto start_new
node -e "fetch('http://127.0.0.1:%PORT%/api/net').then(r=>r.json()).then(d=>process.exit(d.ok?0:1)).catch(()=>process.exit(1))"
if not errorlevel 1 goto running
echo [警告] %PORT% 端口被其他程序占用，改用 5175 启动。
set PORT=5175

:start_new
echo 正在启动捏捏星球局域网服务...
start "Kryptonite 局域网服务（关闭即停止）" /min cmd /k node server.mjs %PORT%

set /a tries=0
:wait_port
set /a tries+=1
netstat -ano | findstr "LISTENING" | findstr ":%PORT%" >nul
if not errorlevel 1 goto ready
if %tries% geq 15 goto failed
ping -n 2 127.0.0.1 >nul
goto wait_port

:ready
node tools/print-urls.mjs %PORT%
echo.
echo 服务已启动。请保持「Kryptonite 局域网服务」窗口开启，
echo 把上面打印的局域网地址发给同一网络的人即可，对方无需下载仓库。
exit /b 0

:running
node tools/print-urls.mjs %PORT%
echo.
echo 服务已经在运行，无需重复启动。
exit /b 0

:no_node
echo [错误] 没有找到 Node.js，请先安装：https://nodejs.org
pause
exit /b 1

:failed
echo [错误] 服务启动失败，请查看最小化的「Kryptonite 局域网服务」窗口中的报错。
pause
exit /b 1
