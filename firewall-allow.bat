@echo off
setlocal
title Daily Workout Tracker - Allow LAN access
cd /d "%~dp0"
rem Adding a firewall rule needs administrator rights: re-launch elevated if necessary.
net session >nul 2>&1
if errorlevel 1 (
  echo Windows Firewall rules can only be changed with administrator rights.
  echo Requesting them now - this adds ONE rule for this app and changes nothing else.
  powershell -NoProfile -Command "Start-Process -FilePath '%~f0' -Verb RunAs"
  exit /b
)
for /f %%P in ('node "%~dp0scripts\lan.mjs" port') do set "PORT=%%P"
if not defined PORT (
  echo ERROR: could not read the port. Is Node.js installed?
  pause
  exit /b 1
)
echo ====================================
echo        DAILY WORKOUT TRACKER
echo ====================================
echo.
echo Allowing incoming TCP port %PORT% (443 = HTTPS through Caddy):
echo   - Private networks only (not Public or Domain)
echo   - Only from devices on the same local subnet
echo   - No other port: the app's internal port and the database stay closed
echo.
rem Delete first so running this twice never creates duplicate rules (and an old port is closed).
netsh advfirewall firewall delete rule name="Daily Workout Tracker (LAN)" >nul 2>&1
netsh advfirewall firewall add rule name="Daily Workout Tracker (LAN)" dir=in action=allow protocol=TCP localport=%PORT% profile=private remoteip=localsubnet edge=no description="Daily Workout Tracker: LAN access only. Remove with firewall-remove.bat."
if errorlevel 1 (
  echo.
  echo ERROR: the firewall rule could not be added.
) else (
  echo.
  echo Done. Make sure your Wi-Fi/Ethernet network profile is set to "Private":
  echo   Settings ^> Network ^& internet ^> your network ^> Network profile type ^> Private
)
echo.
pause
