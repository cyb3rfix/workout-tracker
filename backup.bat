@echo off
setlocal
title Daily Workout Tracker - Backup
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo ERROR: Node.js was not found, so the backup script cannot run.
  pause
  exit /b 1
)
rem Copies the database into backups\. Run stop.bat first; nothing is deleted or overwritten.
node "%~dp0scripts\lan.mjs" backup
set "RESULT=%ERRORLEVEL%"
echo.
echo Press any key to close this window.
pause >nul
exit /b %RESULT%
