@echo off
REM Starts the local server and opens the app. Requires Node.js or Python 3.
cd /d "%~dp0"
where node >nul 2>nul
if %errorlevel%==0 (
  start "" http://localhost:8080/
  node server\server.js %*
  goto :eof
)
where python >nul 2>nul
if %errorlevel%==0 (
  start "" http://localhost:8080/
  python server\server.py %*
  goto :eof
)
echo Neither Node.js nor Python was found. Install one from https://nodejs.org or https://python.org
echo Or open dist\markets-monitor.html directly in your browser.
pause
