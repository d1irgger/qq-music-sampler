@echo off
chcp 65001 >nul
title QQ Music Sampler (Debug)
cd /d "%~dp0"
set "NODE_EXE=%~dp0runtime\node.exe"
if exist "%NODE_EXE%" goto run
where node >nul 2>nul
if errorlevel 1 goto missing
set "NODE_EXE=node"
:run
"%NODE_EXE%" "%~dp0server.mjs" --open
if errorlevel 1 pause
exit /b
:missing
echo Node.js runtime was not found. Keep the runtime folder next to start.vbs.
pause
exit /b 1
