@echo off
setlocal
title Daily Workout Tracker - Status
cd /d "%~dp0"
node "%~dp0scripts\lan.mjs" status
echo.
echo Press any key to close this window.
pause >nul
