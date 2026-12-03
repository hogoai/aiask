@echo off
setlocal
cd /d "%~dp0"
where node.exe >nul 2>nul
if errorlevel 1 (
  echo Node.js was not found. Install or repair the existing Node.js installation.
  pause
  exit /b 1
)
title AIASK-DEV - 127.0.0.1:3001
node.exe scripts\dev-aiask.cjs %*
if errorlevel 1 pause
