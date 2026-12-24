@echo off
title Mini Gadget Helper - Setup
:: Needs admin once, to allow the phone through Windows Firewall
net session >nul 2>&1
if errorlevel 1 (
  powershell -NoProfile -Command "Start-Process -FilePath '%~f0' -Verb RunAs"
  exit /b
)
cd /d "%~dp0"
echo.
echo Allowing phones on your Wi-Fi to reach the helper (port 8770)...
netsh advfirewall firewall delete rule name="Mini Gadget Helper" >nul 2>&1
netsh advfirewall firewall add rule name="Mini Gadget Helper" dir=in action=allow protocol=TCP localport=8770 remoteip=localsubnet profile=any >nul
if errorlevel 1 (echo Could not add firewall rule.) else (echo Firewall rule added.)
echo.
where python >nul 2>&1
if errorlevel 1 (
  py "%~dp0helper.py" --install
) else (
  python "%~dp0helper.py" --install
)
echo.
echo Done. A page with your pairing code has opened in the browser.
echo You can close this window.
pause
