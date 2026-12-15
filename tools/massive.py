"""Massive (massive.com, formerly Polygon.io) data for the snapshot build. Key: GitHub secret MASSIVE_API_KEY, sent only to
Massive's REST API and never written to the site or the log. Free (Basic) plan: about 5 calls a minute, end-of-day data.

Used for:
  * futures settlements: /futures/v1/aggs/{contract}?resolution=1session -> settlement_price of the last completed session,
    which becomes prev_close of ES1/NQ1/YM1/RTY1 (the exchange's official reference, instead of Yahoo's last print).
  * economic data: /fed/v1/inflation, /fed/v1/labor-market, /fed/v1/funding-conditions.
"""
import datetime as dt, json, os, time, urllib.error, urllib.parse, urllib.request

HOSTS = ['https://api.massive.com', 'https://api.polygon.io']   # same API; polygon.io is the old name
_HOST = {}
_calls = {'n': 0, 'last': 0.0}
GAP = 12.5                                                       # 5 calls a minute on the free plan

def key():
    return (os.environ.get('MASSIVE_API_KEY') or '').strip()

def _mask(s):
    return str(s).replace(key() or '\0', '***')

def _get1(base, path, params):
    wait = GAP - (time.time() - _calls['last'])
    if _calls['n'] and wait > 0: time.sleep(wait)
    _calls['n'] += 1; _calls['last'] = time.time()
    url = f'{base}{path}?' + urllib.parse.urlencode(dict(params, apiKey=key()))
    req = urllib.request.Request(url, headers={'accept': 'application/json', 'User-Agent': 'bbg-board-build'})
    try:
        with urllib.request.urlopen(req, timeout=25) as r: j = json.load(r)
    except urllib.error.HTTPError as e:
        body = e.read()[:200].decode('utf-8', 'replace')
        try: body = json.loads(body).get('message') or json.loads(body).get('error') or body
        except Exception: pass
        raise RuntimeError(_mask(f'HTTP {e.code}: {body}'.strip())) from None
    except urllib.error.URLError as e:
        raise ConnectionError(_mask(e.reason)) from None
    if j.get('status') not in ('OK', 'DELAYED', None):
        raise RuntimeError(_mask(f"{path}: {j.get('message') or j.get('error') or j.get('status')}"))
    return j.get('results') or []

def get(path, **params):
    if 'h' in _HOST: return _get1(_HOST['h'], path, params)
    errs = []
    for h in HOSTS:                                    # first call: use the first host that answers
        try: r = _get1(h, path, params); _HOST['h'] = h; return r
        except ConnectionError as e: errs.append(f'{h.split("//")[1]}: {e}')
    raise RuntimeError('no Massive host reachable: ' + '; '.join(errs))

# ---- futures settlements ------------------------------------------------------------------
ROOTS = {'ES=F': 'ES', 'NQ=F': 'NQ', 'YM=F': 'YM', 'RTY=F': 'RTY'}   # quarterly equity-index futures (H, M, U, Z)
MONTHS = {3: 'H', 6: 'M', 9: 'U', 12: 'Z'}

def _third_friday(y, m):
    d = dt.date(y, m, 15)
    return d + dt.timedelta(days=(4 - d.weekday()) % 7)

def contracts(today):
    """Front quarterly contract and, in the 3 weeks before its expiry (the roll), the next one too."""
    y, m = today.year, today.month
    while True:
        qm = next(q for q in (3, 6, 9, 12) if q >= m)
        exp = _third_friday(y, qm)
        if exp >= today: break
        m = qm + 1
        if m > 12: y, m = y + 1, 1
    out = [(MONTHS[qm], y)]
    if (exp - today).days <= 21:
        ny, nq = (y + 1, 3) if qm == 12 else (y, qm + 3)
        out.append((MONTHS[nq], ny))
    return [f'{c}{yy % 10}' for c, yy in out]

def session_end(now_et):
    """Trading date of the futures session running now (sessions open 6pm ET the evening before)."""
    d = now_et.date() + (dt.timedelta(days=1) if now_et.hour >= 18 else dt.timedelta(0))
    while d.weekday() >= 5: d += dt.timedelta(days=1)
    return d.isoformat()

def settlements(now_et, wanted=ROOTS):
    """{root: [{contract, session, settle, close}, ...]} for the candidate contracts, newest session first."""
    out = {}
    for root in sorted(set(wanted.values())):
        for c in contracts(now_et.date()):
            rows = get(f'/futures/v1/aggs/{root}{c}', resolution='1session', limit=5)
            out.setdefault(root, []).append({'contract': root + c, 'rows': [
                {'session': r.get('session_end_date'), 'settle': r.get('settlement_price'), 'close': r.get('close'), 'volume': r.get('volume')} for r in rows]})
    return out

def apply_settlements(quotes, data, now_et, num):
    """Set prev_close of the futures quotes to the official settlement of the last completed session."""
    cur, done = session_end(now_et), []
    for ysym, root in ROOTS.items():
        q = quotes.get(ysym)
        if not q or q.get('last') is None or root not in (data or {}): continue
        best = None
        for c in data[root]:
            rows = [r for r in c['rows'] if r['close']]
            if not rows: continue
            gap = abs(rows[0]['close'] / q['last'] - 1)         # the contract Yahoo is quoting trades nearest its price
            if gap < 0.015 and (best is None or gap < best[0]): best = (gap, c)
        if not best: continue
        st = next((r for r in best[1]['rows'] if r['settle'] and r['session'] and r['session'] < cur), None)
        if not st: continue
        prev = num(st['settle'])
        q.update(prev_close=prev, chg=num(q['last'] - prev), chg_pct=round((q['last'] / prev - 1) * 100, 2),
                 settle=prev, settle_date=st['session'], contract=best[1]['contract'], prev_src='Massive settlement')
        done.append(f"{best[1]['contract']} {prev:g} ({st['session']})")
    return done

# ---- economic data ------------------------------------------------------------------------
def _series(rows, field):
    return [(r['date'], float(r[field])) for r in rows if r.get(field) is not None]   # rows are newest first

def _yoy(d, i):
    """YoY % change at index i of a newest-first monthly series (matches the month a year earlier by date)."""
    if i >= len(d): return None
    y, m = int(d[i][0][:4]), d[i][0][5:7]
    back = next((v for dd, v in d[i:] if dd.startswith(f'{y - 1}-{m}')), None)
    return None if back is None else (d[i][1] / back - 1) * 100

def indicators():
    out = []
    def add(name, value, unit, date, prev, note):
        if value is None: return
        out.append({'name': name, 'value': round(value, 2), 'unit': unit, 'date': date, 'prev': None if prev is None else round(prev, 2), 'note': note})
    inf = get('/fed/v1/inflation', sort='date.desc', limit=16)
    for field, name, note in (('cpi', 'CPI inflation (YoY)', 'BLS CPI-U, all items'), ('cpi_core', 'Core CPI (YoY)', 'BLS, ex food and energy'),
                              ('pce', 'PCE inflation (YoY)', 'BEA PCE price index'), ('pce_core', 'Core PCE (YoY)', 'BEA, the Fed\'s target measure')):
        d = _series(inf, field)
        if d: add(name, _yoy(d, 0), '%', d[0][0], _yoy(d, 1), note)
    lab = get('/fed/v1/labor-market', sort='date.desc', limit=16)
    d = _series(lab, 'unemployment_rate')
    if d: add('Unemployment rate', d[0][1], '%', d[0][0], d[1][1] if len(d) > 1 else None, 'BLS')
    d = _series(lab, 'avg_hourly_earnings')
    if d: add('Avg hourly earnings (YoY)', _yoy(d, 0), '%', d[0][0], _yoy(d, 1), 'BLS, private payrolls')
    d = _series(lab, 'job_openings')
    if d: add('Job openings (JOLTS)', d[0][1] / 1000, 'M', d[0][0], d[1][1] / 1000 if len(d) > 1 else None, 'BLS, millions')
    fund = get('/fed/v1/funding-conditions', sort='date.desc', limit=10)
    d = _series(fund, 'effective_fed_funds_rate')
    if d: add('Fed funds effective rate', d[0][1], '%', d[0][0], d[1][1] if len(d) > 1 else None, 'NY Fed, daily')
    lo, hi = _series(fund, 'fed_funds_target_lower'), _series(fund, 'fed_funds_target_upper')
    if lo and hi and lo[0][0] == hi[0][0]:
        out.append({'name': 'Fed funds target range', 'value': round(hi[0][1], 2), 'unit': '%', 'date': hi[0][0], 'prev': None,
                    'note': f'{lo[0][1]:.2f}–{hi[0][1]:.2f}%', 'range': [lo[0][1], hi[0][1]]})
    if not out: raise RuntimeError('no economic series returned')
    return out
