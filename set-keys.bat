@echo off
REM Saves your API keys for the local LAN server, encrypted to your Windows account (outside this folder).
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "server\set-keys.ps1"
pause
