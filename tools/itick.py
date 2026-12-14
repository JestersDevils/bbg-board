"""iTick (itick.org) quotes for the snapshot build. Key: GitHub secret ITICK_API_KEY, sent only in the `token` header
to api.itick.org and never written to the site or the log. Docs: https://docs.itick.org/

Batch quote endpoints (/{type}/quotes?region=..&codes=A,B) return {code, msg, data: {CODE: {s, ld, o, p, h, l, t, v,
ch, chp}}}. The free plan allows 5 REST calls a minute, so one build makes at most 5 calls (BATCHES, in priority order)
with up to 10 codes each (the lowest plan's per-call limit).
"""
import json, os, urllib.error, urllib.parse, urllib.request

HOSTS = ['https://api-free.itick.org', 'https://api.itick.org']   # free-plan host first; api.itick.org for paid keys
_HOST = {}

def key():
    return (os.environ.get('ITICK_API_KEY') or '').strip()

# (type, region, {yahoo symbol: iTick code}) -- one REST call each, most important first
BATCHES = [
    ('future', 'US', {'ES=F': 'ES', 'NQ=F': 'NQ', 'YM=F': 'YM', 'RTY=F': 'RTY', 'CL=F': 'CL', 'GC=F': 'GC', 'NG=F': 'NG', 'HG=F': 'HG', 'SI=F': 'SI', 'ZN=F': 'ZN'}),
    ('indices', 'GB', {'^GSPC': 'SPX', '^NDX': 'NDX', '^DJI': 'DJI', '^RUT': 'RUT', '^VIX': 'VIX', 'DX-Y.NYB': 'DXY'}),
    ('forex', 'GB', {'EURUSD=X': 'EURUSD', 'JPY=X': 'USDJPY', 'GBPUSD=X': 'GBPUSD', 'CAD=X': 'USDCAD', 'CHF=X': 'USDCHF',
                     'CNY=X': 'USDCNY', 'MXN=X': 'USDMXN', 'AUDUSD=X': 'AUDUSD'}),
    ('stock', 'US', {s: s for s in ['AAPL', 'MSFT', 'NVDA', 'AMZN', 'GOOGL', 'META', 'AVGO', 'TSLA']}),
    ('future', 'US', {'ZB=F': 'ZB', 'RB=F': 'RB', 'HO=F': 'HO', 'PL=F': 'PL', 'ZC=F': 'ZC', 'ZW=F': 'ZW', 'ZS=F': 'ZS', 'BZ=F': 'BZ'}),
]

def _get(path, **params):
    if 'h' not in _HOST:                      # first call: find the host that accepts this key
        errs = []
        for h in HOSTS:
            try: d = _get1(h, path, **params); _HOST['h'] = h; print('itick host:', h); return d
            except RuntimeError as e:
                errs.append(f'{h.split("//")[1]}: {e}')
                if 'HTTP 401' not in str(e) and 'HTTP 403' not in str(e): _HOST['h'] = h; raise
        raise RuntimeError('key rejected by ' + '; '.join(errs))
    return _get1(_HOST['h'], path, **params)

def _get1(base, path, **params):
    req = urllib.request.Request(f'{base}{path}?{urllib.parse.urlencode(params)}',
                                 headers={'accept': 'application/json', 'token': key(), 'User-Agent': 'bbg-board-build'})
    try:
        with urllib.request.urlopen(req, timeout=20) as r: j = json.load(r)
    except urllib.error.HTTPError as e:
        raise RuntimeError(f'HTTP {e.code}: ' + e.read()[:160].decode('utf-8', 'replace').replace(key() or '\0', '***').strip()) from None
    if not isinstance(j, dict) or j.get('code') not in (0, '0', None):
        raise RuntimeError(f"{path}: {str((j or {}).get('msg') or j)[:160]}")
    return j.get('data') or {}

def _f(v):
    try:
        v = float(v)
        return None if v != v or v == 0 else v
    except (TypeError, ValueError):
        return None

def probe():
    """One-time check (result cached in .cache/itick_probe.json) of what this key's plan accepts: a single quote and
    batch quotes of growing size, 13 s apart to respect the free 5-calls-a-minute limit."""
    import time
    path = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '.cache', 'itick_probe.json')
    try: return json.load(open(path))
    except Exception: pass
    res = {}
    tests = [('single', '/future/quote', {'region': 'US', 'code': 'ES'})] + \
            [(f'batch{n}', '/future/quotes', {'region': 'US', 'codes': ','.join(['ES', 'NQ', 'YM', 'RTY', 'CL'][:n])}) for n in (1, 2, 3, 5)]
    for i, (name, path_, params) in enumerate(tests):
        if i: time.sleep(13)
        try:
            d = _get(path_, **params)
            res[name] = 'ok: ' + json.dumps(d)[:160]
        except Exception as e: res[name] = 'error: ' + str(e)[:160]
        print(f'itick probe {name}: {res[name]}')
    os.makedirs(os.path.dirname(path), exist_ok=True); json.dump(res, open(path, 'w'))
    return res

def fill(quotes, meta, num):
    """Use iTick quotes that are newer than Yahoo's and agree with it. Returns (received, used, detail)."""
    import pandas as pd
    got = used = 0; notes = []
    for typ, region, m in BATCHES:
        m = {y: c for y, c in m.items() if y in meta}
        if not m: continue
        try: data = _get(f'/{typ}/quotes', region=region, codes=','.join(m.values()))
        except Exception as e:
            notes.append(f'{typ}: {e}'); continue
        rows = data if isinstance(data, dict) else {}
        got += len(rows)
        for ysym, code in m.items():
            r = rows.get(code) or rows.get(code.upper())
            if not isinstance(r, dict): continue
            last, ts = _f(r.get('ld')), _f(r.get('t'))
            if not last or not ts: continue
            t = pd.Timestamp(int(ts), unit='ms' if ts > 1e11 else 's', tz='UTC')
            q = quotes.get(ysym)
            if q and q.get('last'):
                if abs(last / q['last'] - 1) > 0.05: notes.append(f'{code} skipped ({last} vs Yahoo {q["last"]})'); continue
                qt = pd.Timestamp(q['time']) if q.get('time') else None
                if qt is not None and qt.tzinfo is None: qt = qt.tz_localize('UTC')
                if qt is not None and qt >= t: continue
            disp, name, kind = meta[ysym]
            new = dict(q or {'symbol': ysym, 'display': disp, 'name': name, 'kind': kind}, last=num(last), time=t.isoformat(), src='iTick')
            for k, f in (('open', 'o'), ('high', 'h'), ('low', 'l'), ('prev_close', 'p')):
                if _f(r.get(f)): new[k] = num(_f(r.get(f)))
            if _f(r.get('v')): new['volume'] = num(_f(r.get('v')), 0)
            if new.get('prev_close'):
                new['chg'] = num(new['last'] - new['prev_close']); new['chg_pct'] = round((new['last'] / new['prev_close'] - 1) * 100, 2)
            quotes[ysym] = new; used += 1
    det = f'{got} quotes received, {used} newer than Yahoo used'
    return got, used, det + ('; ' + '; '.join(notes)[:300] if notes else '')
