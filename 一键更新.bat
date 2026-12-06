@echo off
chcp 65001 >nul
cd /d "%~dp0"
title 捏捏星球一键更新

where git >nul 2>nul
if errorlevel 1 (
    echo [错误] 没有找到 Git，请先安装 Git for Windows：https://git-scm.com/download/win
    if /i not "%~1"=="--no-pause" pause
    exit /b 1
)

echo [1/4] 检查本地改动...
set "STASHED=0"
for /f "delims=" %%i in ('git status --porcelain --untracked-files=no') do set "STASHED=1"
if "%STASHED%"=="1" (
    echo 检测到未提交的本地修改，先自动暂存...
    git stash push -m "auto-update"
    if errorlevel 1 (
        echo [错误] 暂存失败，已中止，没有修改任何文件。
        if /i not "%~1"=="--no-pause" pause
        exit /b 1
    )
)

echo [2/4] 拉取 GitHub 最新代码...
git pull --rebase origin main
if errorlevel 1 (
    echo.
    echo [错误] 拉取失败：可能有冲突或网络问题。
    echo 本地修改已保存在 git stash 中，可执行 git stash list 查看。
    if /i not "%~1"=="--no-pause" pause
    exit /b 1
)

if "%STASHED%"=="1" (
    echo [3/4] 恢复本地修改...
    git stash pop
    if errorlevel 1 (
        echo.
        echo [错误] 恢复本地修改时发生冲突，更新已中止。
        echo 修改仍保存在 git stash 中，请手动执行 git stash pop 处理。
        if /i not "%~1"=="--no-pause" pause
        exit /b 1
    )
) else (
    echo [3/4] 没有本地修改需要恢复。
)

echo [4/4] 同步桌面版文件...
if exist "dist\Kryptonite\resources\app" (
    robocopy "app" "dist\Kryptonite\resources\app\app" /MIR /NFL /NDL /NJH /NJS /NP >nul
    robocopy "src" "dist\Kryptonite\resources\app\src" /MIR /NFL /NDL /NJH /NJS /NP >nul
    robocopy "assets" "dist\Kryptonite\resources\app\assets" /MIR /NFL /NDL /NJH /NJS /NP >nul
    robocopy "vendor" "dist\Kryptonite\resources\app\vendor" /MIR /NFL /NDL /NJH /NJS /NP >nul
    copy /y "server.mjs" "dist\Kryptonite\resources\app\server.mjs" >nul
    copy /y "package.json" "dist\Kryptonite\resources\app\package.json" >nul
    echo 桌面版文件已同步。
) else (
    echo 未检测到 dist\Kryptonite，跳过桌面版同步。
)

echo.
echo 更新完成，当前版本：
git log --oneline -1
echo.
echo 如果游戏正在运行，请关闭后重新启动。
if /i not "%~1"=="--no-pause" pause
exit /b 0
