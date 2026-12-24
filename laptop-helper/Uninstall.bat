@echo off
title Mini Gadget Helper - Remove
net session >nul 2>&1
if errorlevel 1 (
  powershell -NoProfile -Command "Start-Process -FilePath '%~f0' -Verb RunAs"
  exit /b
)
cd /d "%~dp0"
where python >nul 2>&1
if errorlevel 1 (py "%~dp0helper.py" --uninstall) else (python "%~dp0helper.py" --uninstall)
netsh advfirewall firewall delete rule name="Mini Gadget Helper" >nul 2>&1
echo Firewall rule removed.
pause
