@echo off
REM Starts the dashboard's local LAN server with your saved keys and opens it in the browser.
REM Close this window to stop it. First time: run set-keys.bat to save your API keys.
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "server\start-local.ps1" %*
