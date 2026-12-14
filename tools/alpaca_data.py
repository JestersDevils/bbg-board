"""Alpaca market-data access shared by the price backfill and the news feed (secrets ALPACA_KEY_ID / ALPACA_SECRET_KEY)."""
import json, os, urllib.request

# ---- Alpaca (optional secrets ALPACA_KEY_ID / ALPACA_SECRET_KEY): backup prices for US stocks & ETFs ----
# Venues: demo/sandbox (data.sandbox.alpaca.markets) and production (data.alpaca.markets, used by paper and live
# trading accounts). ALPACA_ENV = sandbox | production picks one; otherwise the sandbox (demo) is tried first,
# then production, and the first venue that accepts the keys is used.
_ALPACA = {}
def _alpaca_creds():
    return os.environ.get('ALPACA_KEY_ID', '').strip(), os.environ.get('ALPACA_SECRET_KEY', '').strip()

def _alpaca_req(host, path, auth):
    kid, sec = _alpaca_creds()
    h = {'Accept': 'application/json'}
    if auth == 'basic': h['Authorization'] = 'Basic ' + __import__('base64').b64encode(f'{kid}:{sec}'.encode()).decode()
    else: h.update({'APCA-API-KEY-ID': kid, 'APCA-API-SECRET-KEY': sec})
    with urllib.request.urlopen(urllib.request.Request(f'https://{host}{path}', headers=h), timeout=20) as r: return json.load(r)

def alpaca_venue():
    """(host, auth) that accepts the keys, or raises with what each venue answered."""
    if 'venue' in _ALPACA: return _ALPACA['venue']
    env = os.environ.get('ALPACA_ENV', '').strip().lower()
    cands = [('data.sandbox.alpaca.markets', 'header'), ('data.sandbox.alpaca.markets', 'basic'), ('data.alpaca.markets', 'header')]
    if env in ('production', 'paper', 'live'): cands = [c for c in cands if 'sandbox' not in c[0]]
    elif env in ('sandbox', 'demo', 'broker'): cands = [c for c in cands if 'sandbox' in c[0]]
    tried = []
    for host, auth in cands:
        try: _alpaca_req(host, '/v2/stocks/snapshots?feed=iex&symbols=SPY', auth); _ALPACA['venue'] = (host, auth); print(f'alpaca venue: {host} ({auth} auth)'); return host, auth
        except Exception as e: tried.append(f"{host.split('.')[1] if 'sandbox' in host else 'production'}/{auth}: {getattr(e, 'code', e)}")
    raise RuntimeError('keys rejected by every Alpaca venue (' + '; '.join(tried) + ')')

def alpaca_get(path):
    kid, sec = _alpaca_creds()
    if not (kid and sec): return None
    host, auth = alpaca_venue()
    return _alpaca_req(host, path, auth)

def alpaca_hint():
    """Explain a rejected key pair without revealing it."""
    kid, sec = os.environ.get('ALPACA_KEY_ID', ''), os.environ.get('ALPACA_SECRET_KEY', '')
    k, c = kid.strip(), sec.strip()
    bits = [f'key id {len(k)} chars starting {k[:2]!r}', f'secret {len(c)} chars']
    if kid != k or sec != c: bits.append('values had spaces/newlines (trimmed)')
    return ' [' + '; '.join(bits) + ']'

