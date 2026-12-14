#!/usr/bin/env python3
"""Zero-dependency local server (Python 3.8+): serves the app and forwards Alpaca API calls.
Usage: python server/server.py [--port 8080] [--lan]
Optional env: ALPACA_KEY_ID, ALPACA_SECRET_KEY, ALPACA_ENV=paper|live, ALPHAVANTAGE_API_KEY
POST /proxy/pull rebuilds data/market.json right now with tools/fetch_data.py
(needs: pip install -r tools/requirements.txt).
"""
import http.server, json, os, re, socket, subprocess, sys, threading, urllib.parse, urllib.request, urllib.error
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PORT = int(sys.argv[sys.argv.index('--port') + 1]) if '--port' in sys.argv else int(os.environ.get('PORT', 8080))
HOST = '0.0.0.0' if '--lan' in sys.argv else '127.0.0.1'
KEY, SECRET = os.environ.get('ALPACA_KEY_ID'), os.environ.get('ALPACA_SECRET_KEY')
PULL_LOCK = threading.Lock()

# ---- live quotes: Yahoo Finance chart API, polled by the app through GET /proxy/live?symbols=A,B ----
from concurrent.futures import ThreadPoolExecutor
import time as _time
_LIVE, _POOL = {}, ThreadPoolExecutor(8)
def yahoo_quote(sym):
    hit = _LIVE.get(sym)
    if hit and _time.time() - hit[0] < 5: return hit[1]
    url = 'https://query1.finance.yahoo.com/v8/finance/chart/' + urllib.parse.quote(sym) + '?interval=1m&range=1d&includePrePost=true'
    req = urllib.request.Request(url, headers={'User-Agent': 'Mozilla/5.0 (markets-monitor)', 'Accept': 'application/json'})
    with urllib.request.urlopen(req, timeout=10) as r: j = json.load(r)
    res = (j.get('chart') or {}).get('result') or []
    if not res: raise ValueError('no data')
    m = res[0].get('meta') or {}
    last, t = m.get('regularMarketPrice'), m.get('regularMarketTime')
    ts, cl = res[0].get('timestamp') or [], (((res[0].get('indicators') or {}).get('quote') or [{}])[0].get('close') or [])
    for k in range(len(cl) - 1, -1, -1):                  # newest 1-minute bar (includes extended hours)
        if cl[k] is not None:
            if t is None or ts[k] > t: last, t = cl[k], ts[k]
            break
    q = {'last': last, 'time': _time.strftime('%Y-%m-%dT%H:%M:%SZ', _time.gmtime(t)) if t else None,
         'high': m.get('regularMarketDayHigh'), 'low': m.get('regularMarketDayLow'), 'prev_close': m.get('chartPreviousClose') or m.get('previousClose')}
    _LIVE[sym] = (_time.time(), q); return q

def live_quotes(symbols):
    syms = [x for x in dict.fromkeys(symbols) if re.fullmatch(r'[\w^=.\-]{1,20}', x)][:80]
    out, errs = {}, {}
    for sym, fut in [(x, _POOL.submit(yahoo_quote, x)) for x in syms]:
        try: out[sym] = fut.result(timeout=15)
        except Exception as e: errs[sym] = str(e)[:80]
    return {'quotes': out, 'errors': errs, 'source': 'Yahoo Finance chart API'}

def pull():
    """Run the data collector once (one at a time). Returns (ok, message)."""
    if not PULL_LOCK.acquire(blocking=False): return False, 'A data pull is already running.'
    try:
        (ROOT / 'data').mkdir(exist_ok=True)
        env = dict(os.environ, MM_CACHE_DIR=str(ROOT / '.cache'))
        r = subprocess.run([sys.executable, str(ROOT / 'tools' / 'fetch_data.py'), str(ROOT / 'data' / 'market.json')],
                           cwd=str(ROOT), env=env, capture_output=True, text=True, timeout=300)
        out = (r.stdout + r.stderr).strip().splitlines()
        return r.returncode == 0, (out[-1] if out else '') if r.returncode else next((l for l in out if l.startswith('wrote')), 'done')
    except Exception as e: return False, str(e)
    finally: PULL_LOCK.release()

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

    def do_POST(self):
        if self.path.split('?')[0].endswith('/proxy/pull'):
            if self.client_address[0] not in ('127.0.0.1', '::1') and '--lan-pull' not in sys.argv:
                return self.send_json(403, {'ok': False, 'message': 'Data pulls are allowed from this computer only (start with --lan-pull to allow other devices).'})
            ok, msg = pull()
            return self.send_json(200 if ok else 500, {'ok': ok, 'message': msg})
        return self.send_json(405, {'message': 'Method not allowed'})

    def do_GET(self):
        path, _, query = self.path.partition('?'); q = ('?' + query) if query else ''
        if path.endswith('/proxy/health'): return self.send_json(200, {'ok': True, 'serverKeys': bool(KEY and SECRET), 'pull': True, 'live': True})
        if path.endswith('/proxy/live'):
            syms = urllib.parse.parse_qs(query).get('symbols', [''])[0].split(',')
            return self.send_json(200, live_quotes([x.strip() for x in syms if x.strip()]))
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
