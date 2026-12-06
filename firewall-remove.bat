@echo off
setlocal
title Daily Workout Tracker - Remove LAN access
net session >nul 2>&1
if errorlevel 1 (
  echo Requesting administrator rights...
  powershell -NoProfile -Command "Start-Process -FilePath '%~f0' -Verb RunAs"
  exit /b
)
netsh advfirewall firewall delete rule name="Daily Workout Tracker (LAN)"
echo.
echo Other devices can no longer reach the app. Nothing else was changed.
pause
