@echo off
chcp 65001 >nul
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0programme\installer.ps1" -Retirer
echo.
pause
