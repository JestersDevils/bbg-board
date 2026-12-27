"""Massive (massive.com, formerly Polygon.io) data for the snapshot build. Key: environment variable MASSIVE_API_KEY (set by the local server), sent only to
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

# ---- funding conditions + full economy tables (two dashboard windows) ----------------------
def _latest(rows, f, skip=0):
    """(date, value) of the newest non-empty value of field f (rows newest first), skipping `skip` earlier observations."""
    d = [(r['date'], r[f]) for r in rows if r.get(f) is not None]
    return d[skip] if len(d) > skip else (None, None)

FUNDING = [  # field, label, kind ('rate' or 'amount'), 25th/75th percentile fields, volume field, note
    ('effective_fed_funds_rate', 'Effective fed funds (EFFR)', 'rate', None, None, 'effective_fed_funds_volume', 'Unsecured interbank'),
    ('interest_on_reserve_balances', 'Interest on reserves (IORB)', 'rate', None, None, None, 'Fed administered rate'),
    ('secured_overnight_financing_rate', 'SOFR', 'rate', 'sofr_25th_percentile', 'sofr_75th_percentile', 'sofr_volume', 'Treasury repo, broad'),
    ('tri_party_general_collateral_rate', 'Tri-party GC (TGCR)', 'rate', 'tgcr_25th_percentile', 'tgcr_75th_percentile', 'tri_party_general_collateral_volume', 'Tri-party repo'),
    ('overnight_bank_funding_rate', 'Overnight bank funding (OBFR)', 'rate', 'obfr_25th_percentile', 'obfr_75th_percentile', 'obfr_volume', 'Fed funds + eurodollar'),
    ('financial_commercial_paper_90d_rate', '90d AA financial CP', 'rate', None, None, None, 'Discount basis'),
    ('nonfinancial_commercial_paper_90d_rate', '90d AA nonfinancial CP', 'rate', None, None, None, 'Discount basis'),
    ('fed_overnight_reverse_repo_treasury_amount', 'Fed ON reverse repo (RRP)', 'amount', None, None, None, '$bn, cash parked at the Fed'),
    ('fed_overnight_repo_treasury_amount', 'Fed overnight repo', 'amount', None, None, None, '$bn, Fed lending to dealers'),
]

def funding_table(rows):
    rows = sorted(rows, key=lambda r: r['date'], reverse=True)
    out = []
    for f, name, kind, p25, p75, vol, note in FUNDING:
        (d0, v0), (_, v1) = _latest(rows, f), _latest(rows, f, 1)
        if v0 is None: continue
        wk = next((r[f] for r in rows if r.get(f) is not None and r['date'] <= (dt.date.fromisoformat(d0) - dt.timedelta(days=7)).isoformat()), None)
        mo = next((r[f] for r in rows if r.get(f) is not None and r['date'] <= (dt.date.fromisoformat(d0) - dt.timedelta(days=30)).isoformat()), None)
        k = 100 if kind == 'rate' else 1                 # rates: change in bp; amounts: change in $bn
        r0 = next(r for r in rows if r['date'] == d0)
        out.append({'id': f, 'name': name, 'kind': kind, 'value': v0, 'date': d0, 'note': note,
                    'chg_1d': None if v1 is None else round((v0 - v1) * k, 2), 'chg_1w': None if wk is None else round((v0 - wk) * k, 2),
                    'chg_1m': None if mo is None else round((v0 - mo) * k, 2),
                    'p25': r0.get(p25) if p25 else None, 'p75': r0.get(p75) if p75 else None, 'volume': r0.get(vol) if vol else None})
    (dl, lo), (_, hi) = _latest(rows, 'fed_funds_target_lower'), _latest(rows, 'fed_funds_target_upper')
    move = None
    tr = [(r['date'], r.get('fed_funds_target_lower'), r.get('fed_funds_target_upper')) for r in rows if r.get('fed_funds_target_lower') is not None]
    for a, b in zip(tr, tr[1:]):                          # newest first: first change found is the latest policy move
        if (a[1], a[2]) != (b[1], b[2]):
            move = {'date': a[0], 'from': [b[1], b[2]], 'to': [a[1], a[2]], 'bp': round((a[2] - b[2]) * 100)}; break
    v = {r['id']: r['value'] for r in out}
    sp = lambda a, b: round((v[a] - v[b]) * 100, 1) if a in v and b in v else None
    return {'date': dl, 'range': [lo, hi] if lo is not None else None, 'last_move': move, 'rows': out,
            'spreads': {'sofr_iorb': sp('secured_overnight_financing_rate', 'interest_on_reserve_balances'),
                        'effr_iorb': sp('effective_fed_funds_rate', 'interest_on_reserve_balances'),
                        'sofr_effr': sp('secured_overnight_financing_rate', 'effective_fed_funds_rate'),
                        'cp_sofr': sp('financial_commercial_paper_90d_rate', 'secured_overnight_financing_rate')}}

def economy_table(inf, exp, lab, ylds):
    out = []
    def add(group, name, value, unit, date, prev, note, chg_unit=None):
        if value is None: return
        out.append({'group': group, 'name': name, 'value': round(value, 3), 'unit': unit, 'date': date,
                    'prev': None if prev is None else round(prev, 3), 'chg': None if prev is None else round(value - prev, 3), 'note': note})
    def level_yoy(rows, f, group, name, note, unit='', mom=False):
        d = _series(rows, f)
        if not d: return
        add(group, name + ' (YoY)', _yoy(d, 0), '%', d[0][0], _yoy(d, 1), note)
        if mom and len(d) > 2:
            add(group, name + ' (MoM)', (d[0][1] / d[1][1] - 1) * 100, '%', d[0][0], (d[1][1] / d[2][1] - 1) * 100, note)
        add(group, name + ' (level)', d[0][1], unit, d[0][0], d[1][1] if len(d) > 1 else None, 'index' if not unit else note)
    inf, exp, lab, ylds = (sorted(x, key=lambda r: r['date'], reverse=True) for x in (inf, exp, lab, ylds))
    level_yoy(inf, 'cpi', 'Inflation', 'CPI', 'BLS CPI-U, all items, NSA', mom=True)
    level_yoy(inf, 'cpi_core', 'Inflation', 'Core CPI', 'BLS, ex food and energy', mom=True)
    level_yoy(inf, 'pce', 'Inflation', 'PCE price index', 'BEA', mom=True)
    level_yoy(inf, 'pce_core', 'Inflation', 'Core PCE', "BEA, the Fed's target measure", mom=True)
    d = _series(inf, 'pce_spending')
    if len(d) > 2: add('Inflation', 'Consumer spending (MoM)', (d[0][1] / d[1][1] - 1) * 100, '%', d[0][0], (d[1][1] / d[2][1] - 1) * 100, f'BEA nominal PCE, ${d[0][1] / 1000:,.1f}tn annualised')
    for f, name, note in (('model_1_year', '1-year expected inflation', 'Cleveland Fed model'), ('model_5_year', '5-year expected inflation', 'Cleveland Fed model'),
                          ('model_10_year', '10-year expected inflation', 'Cleveland Fed model'), ('model_30_year', '30-year expected inflation', 'Cleveland Fed model'),
                          ('market_5_year', '5-year breakeven', 'Treasuries vs TIPS'), ('market_10_year', '10-year breakeven', 'Treasuries vs TIPS'),
                          ('forward_years_5_to_10', '5y5y forward breakeven', 'Market, 5–10 years ahead')):
        d = _series(exp, f)
        if d: add('Inflation expectations', name, d[0][1], '%', d[0][0], d[1][1] if len(d) > 1 else None, note)
    for f, name, unit, note, k in (('unemployment_rate', 'Unemployment rate', '%', 'BLS', 1), ('labor_force_participation_rate', 'Participation rate', '%', 'BLS', 1),
                                   ('job_openings', 'Job openings (JOLTS)', 'M', 'BLS, millions', 1000)):
        d = _series(lab, f)
        if d: add('Labor market', name, d[0][1] / k, unit, d[0][0], d[1][1] / k if len(d) > 1 else None, note)
    d = _series(lab, 'avg_hourly_earnings')
    if d:
        add('Labor market', 'Avg hourly earnings (YoY)', _yoy(d, 0), '%', d[0][0], _yoy(d, 1), 'BLS, private payrolls')
        add('Labor market', 'Avg hourly earnings', d[0][1], '$', d[0][0], d[1][1] if len(d) > 1 else None, 'USD per hour')
    names = [('yield_1_month', '1M'), ('yield_3_month', '3M'), ('yield_1_year', '1Y'), ('yield_2_year', '2Y'), ('yield_5_year', '5Y'), ('yield_10_year', '10Y'), ('yield_30_year', '30Y')]
    for f, t in names:
        d = _series(ylds, f)
        if d: add('Treasury yields', f'{t} Treasury', d[0][1], '%', d[0][0], d[1][1] if len(d) > 1 else None, 'Fed H.15, constant maturity')
    for a, b, name in (('yield_10_year', 'yield_2_year', '2s10s curve'), ('yield_10_year', 'yield_3_month', '3m10y curve')):
        x, y = _series(ylds, a), _series(ylds, b)
        if x and y and x[0][0] == y[0][0]:
            add('Treasury yields', name, (x[0][1] - y[0][1]) * 100, 'bp', x[0][0],
                (x[1][1] - y[1][1]) * 100 if len(x) > 1 and len(y) > 1 else None, 'Spread; negative = inverted')
    return out

def economy():
    """Both windows' data: 5 calls (spaced for the 5 calls/minute limit)."""
    since = (dt.date.today() - dt.timedelta(days=200)).isoformat()
    fund = get('/fed/v1/funding-conditions', **{'date.gte': since, 'sort': 'date.desc', 'limit': 300})
    inf = get('/fed/v1/inflation', sort='date.desc', limit=16)
    exp = get('/fed/v1/inflation-expectations', sort='date.desc', limit=4)
    lab = get('/fed/v1/labor-market', sort='date.desc', limit=16)
    ylds = get('/fed/v1/treasury-yields', sort='date.desc', limit=10)
    return {'funding': funding_table(fund), 'economy': economy_table(inf, exp, lab, ylds),
            'source': 'Massive /fed/v1 (FRED, NY Fed, BLS, BEA, Cleveland Fed)'}

# ---- corporate events (Wall Street Horizon via /tmx/v1/corporate-events; needs a plan that includes it) ----------
EARN_TYPES = {'earnings_announcement_date', 'earnings_results_announcement'}
CORP_TYPES = {'dividend': 'Dividend', 'stock_split': 'Stock split', 'shareholder_meeting': 'Shareholder meeting', 'analyst_day': 'Analyst day',
              'capital_markets_day': 'Capital markets day', 'research_and_development_day': 'R&D day', 'business_update': 'Business update',
              'sales_update': 'Sales update', 'production_update': 'Production update'}

def corporate_events(start, end, tickers):
    """Earnings dates and other corporate events for `tickers` between two dates (YYYY-MM-DD), one call."""
    rows = get('/tmx/v1/corporate-events', **{'date.gte': start, 'date.lte': end, 'ticker.any_of': ','.join(sorted(tickers)),
                                               'sort': 'date.asc', 'limit': 1000})
    earn, corp, seen = [], [], set()
    for r in rows:
        if (r.get('status') or '').lower() in ('canceled', 'postponed') or not r.get('date') or not r.get('ticker'): continue
        t, name = r.get('type'), (r.get('name') or '').strip()
        if t in EARN_TYPES:
            if (r['ticker'], r['date']) in seen: continue
            seen.add((r['ticker'], r['date']))
            low = name.lower()
            timing = 'pre-market' if 'before mkt' in low or 'before market' in low else 'post-market' if 'after mkt' in low or 'after market' in low else None
            earn.append({'symbol': r['ticker'], 'name': r.get('company_name') or r['ticker'], 'date': r['date'], 'estimate': None, 'actual': None,
                         'timing': timing, 'status': r.get('status'), 'title': name, 'url': r.get('url')})
        elif t in CORP_TYPES:
            corp.append({'symbol': r['ticker'], 'company': r.get('company_name') or r['ticker'], 'date': r['date'], 'type': CORP_TYPES[t],
                         'title': name or CORP_TYPES[t], 'status': r.get('status'), 'url': r.get('url')})
    return {'earnings': earn, 'corporate': corp}
