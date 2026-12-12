#!/usr/bin/env python3
"""Zero-dependency local server (Python 3.8+): serves the app and forwards Alpaca API calls.
Usage: python server/server.py [--port 8080] [--lan]
Optional env: ALPACA_KEY_ID, ALPACA_SECRET_KEY, ALPACA_ENV=paper|live
"""
import http.server, json, os, re, socket, sys, urllib.request, urllib.error
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PORT = int(sys.argv[sys.argv.index('--port') + 1]) if '--port' in sys.argv else int(os.environ.get('PORT', 8080))
HOST = '0.0.0.0' if '--lan' in sys.argv else '127.0.0.1'
KEY, SECRET = os.environ.get('ALPACA_KEY_ID'), os.environ.get('ALPACA_SECRET_KEY')

class H(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *a, **k): super().__init__(*a, directory=str(ROOT), **k)
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map, '.webmanifest': 'application/manifest+json', '.js': 'text/javascript', '.svg': 'image/svg+xml'}

    def send_json(self, code, obj):
        b = json.dumps(obj).encode(); self.send_response(code)
        self.send_header('Content-Type', 'application/json'); self.send_header('Cache-Control', 'no-store'); self.send_header('Content-Length', str(len(b)))
        self.end_headers(); self.wfile.write(b)

    def forward(self, url):
        h = {'Accept': 'application/json', 'User-Agent': 'markets-monitor-local'}
        kid = self.headers.get('APCA-API-KEY-ID') or KEY; sec = self.headers.get('APCA-API-SECRET-KEY') or SECRET
        if kid and sec: h['APCA-API-KEY-ID'] = kid; h['APCA-API-SECRET-KEY'] = sec
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=h), timeout=30) as r: code, body = r.status, r.read()
        except urllib.error.HTTPError as e: code, body = e.code, e.read()
        except Exception as e: return self.send_json(502, {'message': f'Upstream error: {e}'})
        self.send_response(code); self.send_header('Content-Type', 'application/json'); self.send_header('Cache-Control', 'no-store')
        self.send_header('Content-Length', str(len(body))); self.end_headers(); self.wfile.write(body)

    def do_GET(self):
        path, _, query = self.path.partition('?'); q = ('?' + query) if query else ''
        if path.endswith('/proxy/health'): return self.send_json(200, {'ok': True, 'serverKeys': bool(KEY and SECRET)})
        m = re.search(r'/proxy/data(/v\d.*)$', path)
        if m: return self.forward('https://data.alpaca.markets' + m.group(1) + q)
        m = re.search(r'/proxy/trade(/v2/clock)$', path)
        if m:
            env = self.headers.get('X-Alpaca-Env') or os.environ.get('ALPACA_ENV', 'paper')
            return self.forward(('https://api.alpaca.markets' if env == 'live' else 'https://paper-api.alpaca.markets') + m.group(1) + q)
        if '/proxy/' in path: return self.send_json(403, {'message': 'Not forwarded'})
        if path.startswith('/server/'): return self.send_json(403, {'message': 'Forbidden'})
        return super().do_GET()

    def log_message(self, *a): pass

if __name__ == '__main__':
    print(f'US Markets Monitor running:  http://localhost:{PORT}/')
    if HOST == '0.0.0.0':
        try:
            s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); s.connect(('10.255.255.255', 1)); print(f'  On other devices (same Wi-Fi):  http://{s.getsockname()[0]}:{PORT}/'); s.close()
        except Exception: pass
    if KEY and SECRET: print('  Using API keys from environment variables.')
    print('Press Ctrl+C to stop.')
    http.server.ThreadingHTTPServer((HOST, PORT), H).serve_forever()
