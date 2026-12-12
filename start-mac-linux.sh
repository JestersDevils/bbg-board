#!/usr/bin/env sh
# Starts the local server and opens the app. Requires Node.js or Python 3.
cd "$(dirname "$0")"
URL=http://localhost:8080/
( sleep 1; (command -v open >/dev/null && open "$URL") || (command -v xdg-open >/dev/null && xdg-open "$URL") ) >/dev/null 2>&1 &
if command -v node >/dev/null 2>&1; then exec node server/server.js "$@"; fi
if command -v python3 >/dev/null 2>&1; then exec python3 server/server.py "$@"; fi
echo "Install Node.js or Python 3, or open dist/markets-monitor.html directly."
