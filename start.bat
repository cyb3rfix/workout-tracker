@echo off
setlocal
title Daily Workout Tracker - Start
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo ====================================
  echo        DAILY WORKOUT TRACKER
  echo ====================================
  echo.
  echo ERROR: Node.js was not found. Install the LTS version from https://nodejs.org
  echo        then double-click start.bat again.
  echo.
  echo Status: NOT RUNNING
  echo.
  pause
  exit /b 1
)
node "%~dp0scripts\lan.mjs" start
set "RESULT=%ERRORLEVEL%"
echo.
echo Press any key to close this window.
pause >nul
exit /b %RESULT%
