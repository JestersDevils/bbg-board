"""EODHD (eodhd.com) quotes for the snapshot build.

Key: GitHub secret EODHD_API_KEY (falls back to MACROFINANCE_API_KEY). The key is only sent to eodhd.com and is never
written to the site or the log. Real-time endpoint: /api/real-time/{TICKER}?s=T2,T3&api_token=KEY&fmt=json
(every ticker counts as one API call against the plan's daily limit).
"""
import json, os, time, urllib.error, urllib.parse, urllib.request

BASE = 'https://eodhd.com/api'

def key():
    return (os.environ.get('EODHD_API_KEY') or os.environ.get('MACROFINANCE_API_KEY') or '').strip()

# Yahoo symbol (used across the app) -> EODHD ticker
MAP = {
    '^GSPC': 'GSPC.INDX', '^NDX': 'NDX.INDX', '^DJI': 'DJI.INDX', '^RUT': 'RUT.INDX', '^VIX': 'VIX.INDX',
    'DX-Y.NYB': 'DXY.INDX',
    'EURUSD=X': 'EURUSD.FOREX', 'JPY=X': 'USDJPY.FOREX', 'GBPUSD=X': 'GBPUSD.FOREX', 'CAD=X': 'USDCAD.FOREX',
    'CHF=X': 'USDCHF.FOREX', 'CNY=X': 'USDCNY.FOREX', 'MXN=X': 'USDMXN.FOREX', 'AUDUSD=X': 'AUDUSD.FOREX',
    '^IRX': 'US3M.GBOND', '2YY=F': 'US2Y.GBOND', '^FVX': 'US5Y.GBOND', '^TNX': 'US10Y.GBOND', '^TYX': 'US30Y.GBOND',
}
STOCK_GROUPS = ('megacaps', 'sectors')

def _get(path, **params):
    params.update(api_token=key(), fmt='json')
    url = f'{BASE}{path}?{urllib.parse.urlencode(params)}'
    req = urllib.request.Request(url, headers={'Accept': 'application/json', 'User-Agent': 'bbg-board-build'})
    try:
        with urllib.request.urlopen(req, timeout=25) as r: return json.load(r)
    except urllib.error.HTTPError as e:   # never echo the URL (it holds the key)
        body = e.read()[:160].decode('utf-8', 'replace').replace(key() or '\0', '***')
        raise RuntimeError(f'HTTP {e.code}: {body.strip()}') from None

def account():
    """{'plan', 'used', 'limit'} for today (no secrets); {} if unavailable."""
    try:
        u = _get('/user')
        return {'plan': u.get('subscriptionType', '?'), 'used': int(u.get('apiRequests') or 0), 'limit': int(u.get('dailyRateLimit') or 0)}
    except Exception as e:
        print(f'eodhd account info unavailable ({e})'); return {}

def budget(acct, wanted, now=None):
    """How many tickers this build may ask for: the calls left today spread over the builds left before the
    daily reset (00:00 UTC, one build per ~5 min), at least 1 while any are left."""
    import datetime as dt
    if not acct or not acct.get('limit'): return wanted
    left = acct['limit'] - acct['used'] - 2          # keep a little headroom
    if left <= 0: return 0
    now = now or dt.datetime.now(dt.timezone.utc)
    builds_left = max(1, int((24 * 60 - (now.hour * 60 + now.minute)) / 5))
    return min(wanted, max(1, left // builds_left))

def realtime(tickers, chunk=15):
    out = {}
    for i in range(0, len(tickers), chunk):
        part = tickers[i:i + chunk]
        j = _get('/real-time/' + urllib.parse.quote(part[0]), **({'s': ','.join(part[1:])} if len(part) > 1 else {}))
        for r in (j if isinstance(j, list) else [j]):
            if isinstance(r, dict) and r.get('code'): out[r['code']] = r
    return out

def _f(v):
    try:
        v = float(v)
        return None if v != v else v
    except (TypeError, ValueError):
        return None

def fill(quotes, groups, meta, num, limit=None):
    """Overwrite quotes with EODHD values when they are newer than Yahoo's and agree with it (guards bad mappings).
    Returns (n_received, n_used, detail)."""
    import pandas as pd
    want = {y: e for y, e in MAP.items() if y in meta}
    for g in STOCK_GROUPS:
        for s in groups.get(g, []): want[s] = s + '.US'
    if limit is not None: want = dict(list(want.items())[:limit])   # MAP order = priority (indices first)
    if not want: return 0, 0, 'daily EODHD call limit reached; waiting for the reset at 00:00 UTC'
    rows = realtime(list(want.values()))
    used = 0
    for ysym, code in want.items():
        r = rows.get(code)
        if not r: continue
        last, prev, ts = _f(r.get('close')), _f(r.get('previousClose')), _f(r.get('timestamp'))
        if not last or not ts: continue
        t = pd.Timestamp(int(ts), unit='s', tz='UTC')
        q = quotes.get(ysym)
        if q and q.get('last'):
            if abs(last / q['last'] - 1) > (0.15 if code.endswith('.GBOND') else 0.05): continue   # different instrument / units
            qt = pd.Timestamp(q['time']) if q.get('time') else None
            if qt is not None and qt.tzinfo is None: qt = qt.tz_localize('UTC')
            if qt is not None and qt >= t: continue
        disp, name, kind = meta[ysym]
        new = dict(q or {'symbol': ysym, 'display': disp, 'name': name, 'kind': kind}, last=num(last), time=t.isoformat(), src='EODHD')
        if prev: new['prev_close'] = num(prev)
        for k in ('open', 'high', 'low'):
            v = _f(r.get(k))
            if v: new[k] = num(v)
        if _f(r.get('volume')): new['volume'] = num(_f(r.get('volume')), 0)
        if new.get('prev_close'):
            new['chg'] = num(new['last'] - new['prev_close']); new['chg_pct'] = round((new['last'] / new['prev_close'] - 1) * 100, 2)
        quotes[ysym] = new; used += 1
    return len(rows), used, f'{len(rows)} of {len(want)} tickers returned, {used} newer than Yahoo used'
