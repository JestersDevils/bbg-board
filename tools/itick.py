"""iTick (itick.org) quotes for the snapshot build. Key: GitHub secret ITICK_API_KEY, sent only in the `token` header
to api.itick.org and never written to the site or the log. Docs: https://docs.itick.org/

Single quotes (/{type}/quote?region=..&code=..) return {code, msg, data: {s, ld, o, p, h, l, t, v, ch, chp}}.
The free plan (host api-free.itick.org) allows only single-instrument quotes, 5 calls a minute.
"""
import json, os, urllib.error, urllib.parse, urllib.request

HOSTS = ['https://api-free.itick.org', 'https://api.itick.org']   # free-plan host first; api.itick.org for paid keys
_HOST = {}

def key():
    return (os.environ.get('ITICK_API_KEY') or '').strip()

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

# Free plan: single-instrument quotes only, 5 calls a minute shared with the Cloudflare Worker relay, so the build
# takes just these (the Worker refreshes the full rotation every minute). ITICK_BUILD_SYMBOLS overrides.
SINGLES = {'ES=F': ('future', 'US', 'ES'), 'NQ=F': ('future', 'US', 'NQ'), 'YM=F': ('future', 'US', 'YM'), 'RTY=F': ('future', 'US', 'RTY'),
           'CL=F': ('future', 'US', 'CL'), 'GC=F': ('future', 'US', 'GC'), 'NG=F': ('future', 'US', 'NG'), 'HG=F': ('future', 'US', 'HG'),
           'SI=F': ('future', 'US', 'SI'), 'ZN=F': ('future', 'US', 'ZN'), 'ZB=F': ('future', 'US', 'ZB'),
           'EURUSD=X': ('forex', 'GB', 'EURUSD'), 'JPY=X': ('forex', 'GB', 'USDJPY'), 'GBPUSD=X': ('forex', 'GB', 'GBPUSD')}
BUILD_DEFAULT = []   # the Cloudflare Worker uses the iTick allowance; set ITICK_BUILD_SYMBOLS (e.g. ES=F,NQ=F,CL=F) to use it here

def fill(quotes, meta, num):
    """Use iTick quotes that are newer than Yahoo's and agree with it. Returns (received, used, detail)."""
    import pandas as pd
    raw = (os.environ.get('ITICK_BUILD_SYMBOLS') or ','.join(BUILD_DEFAULT)).strip()
    if not raw or raw.lower() == 'none': return 0, 0, 'build iTick calls turned off (the Cloudflare Worker uses the allowance; set ITICK_BUILD_SYMBOLS to use it here)'
    want = [x.strip() for x in raw.split(',') if x.strip() in SINGLES and x.strip() in meta][:5]
    got = used = 0; notes = []
    for ysym in want:
        typ, region, code = SINGLES[ysym]
        try: r = _get(f'/{typ}/quote', region=region, code=code)
        except Exception as e:
            notes.append(f'{code}: {e}'); continue
        if not isinstance(r, dict): continue
        got += 1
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
    det = f'{got} of {len(want)} quotes received ({", ".join(SINGLES[w][2] for w in want)}), {used} newer than Yahoo used'
    return got, used, det + ('; ' + '; '.join(notes)[:300] if notes else '')
