@echo off
setlocal
title Daily Workout Tracker - Stop
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo ERROR: Node.js was not found, so the stop script cannot run.
  pause
  exit /b 1
)
node "%~dp0scripts\lan.mjs" stop
set "RESULT=%ERRORLEVEL%"
echo.
echo Press any key to close this window.
pause >nul
exit /b %RESULT%
