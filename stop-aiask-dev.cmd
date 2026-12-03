@echo off
setlocal
cd /d "%~dp0"
node.exe scripts\dev-aiask.cjs --stop
if errorlevel 1 pause
