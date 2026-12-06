@echo off
chcp 65001 >nul
cd /d "%~dp0"
title 捏捏星球启动器
set PORT=5173

where node >nul 2>nul
if errorlevel 1 goto no_node

netstat -ano | findstr "LISTENING" | findstr ":%PORT%" >nul
if errorlevel 1 goto start_new
node -e "fetch('http://127.0.0.1:%PORT%/api/net').then(r=>r.json()).then(d=>process.exit(d.ok?0:1)).catch(()=>process.exit(1))"
if not errorlevel 1 goto running
echo [警告] 5173 端口被其他程序占用（不是本游戏服务），改用 5175 启动。
set PORT=5175

:start_new
echo 正在启动捏捏星球...
start "Kryptonite 服务窗口（关闭即停止）" /min cmd /k node server.mjs %PORT%

set /a tries=0
:wait_port
set /a tries+=1
netstat -ano | findstr "LISTENING" | findstr ":%PORT%" >nul
if not errorlevel 1 goto ready
if %tries% geq 15 goto failed
timeout /t 1 >nul
goto wait_port

:ready
call :ensure_tunnel
node tools/print-urls.mjs %PORT%
start "" "http://localhost:%PORT%"
echo 已启动。关闭「Kryptonite 服务窗口」和「Kryptonite 手机隧道」即可停止。
timeout /t 6 >nul
exit /b 0

:running
call :ensure_tunnel
node tools/print-urls.mjs %PORT%
echo 服务已经在运行，正在打开浏览器...
start "" "http://localhost:%PORT%"
timeout /t 4 >nul
exit /b 0

:ensure_tunnel
node -e "fetch('http://127.0.0.1:%PORT%/api/net').then(r=>r.json()).then(d=>process.exit(d.publicUrl?0:1)).catch(()=>process.exit(1))"
if not errorlevel 1 goto :eof
echo 正在建立手机 HTTPS 隧道...
start "Kryptonite 手机隧道（关闭即停止）" /min cmd /k node tools/tunnel.mjs %PORT%
set /a t=0
:tunnel_wait
if exist ".workbuddy\public-url.txt" goto tunnel_ok
set /a t+=1
if %t% geq 20 goto tunnel_ok
timeout /t 1 >nul
goto tunnel_wait
:tunnel_ok
goto :eof

:no_node
echo [错误] 没有找到 Node.js，请先安装：https://nodejs.org
pause
exit /b 1

:failed
echo [错误] 服务启动失败，请查看最小化的「Kryptonite 服务窗口」中的报错。
pause
exit /b 1
