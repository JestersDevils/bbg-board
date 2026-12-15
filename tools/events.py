"""Economic calendar, earnings, latest US data and top news for market.json.

Sources (each optional; failures are reported, never fatal):
  * Economic calendar: Forex Factory weekly calendar feed (nfs.faireconomy.media), this week + next week.
  * NYSE holidays/early closes: pandas_market_calendars.
  * Alpha Vantage (needs ALPHAVANTAGE_API_KEY; free key = 25 calls/day, so results are cached):
      EARNINGS_CALENDAR (daily),  [NEWS_SENTIMENT is premium-only, so news comes from RSS]
      NONFARM_PAYROLL / RETAIL_SALES / REAL_GDP (daily; CPI / UNEMPLOYMENT / FEDERAL_FUNDS_RATE only without Massive).
  * Massive (needs MASSIVE_API_KEY): CPI, core CPI, PCE, core PCE, unemployment, wages, job openings, fed funds (daily).
  * Headlines: CNBC, Financial Times, New York Times, WSJ, MarketWatch, Yahoo Finance, Federal Reserve RSS;
    AP and Reuters via Google News search RSS (neither publishes public RSS).
"""
import csv, io, json, os, time, re, html, urllib.request, urllib.parse
import xml.etree.ElementTree as ET
from email.utils import parsedate_to_datetime
import pandas as pd
from status import mark

UA = {'User-Agent': 'Mozilla/5.0 (markets-monitor; +https://github.com/JestersDevils/bbg-board)'}
CACHE = os.environ.get('MM_CACHE_DIR', '.cache')
AV_KEY = os.environ.get('ALPHAVANTAGE_API_KEY', '').strip()
FH_KEY = os.environ.get('FINNHUB_API_KEY', '').strip()   # GitHub secret; never written to the site
_av_calls = {'n': 0, 'last': 0.0}

def _get(url, timeout=25):
    with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=timeout) as r:
        return r.read().decode('utf-8', 'replace')

def cached(name, ttl_hours, fetch, errors, retry_hours=6):
    """Return cached value if fresh; else fetch, store, return.
    After a failure, don't retry for retry_hours (protects the 25 calls/day Alpha Vantage limit);
    keep serving the last good copy meanwhile."""
    os.makedirs(CACHE, exist_ok=True)
    path = os.path.join(CACHE, name + '.json')
    old = None
    if os.path.exists(path):
        try:
            old = json.load(open(path))
            if old.get('saved') and time.time() - old['saved'] < ttl_hours * 3600:
                mark(name, True, 'cached', old['saved']); return old.get('data'), old['saved']
            if old.get('failed_at') and time.time() - old['failed_at'] < retry_hours * 3600:
                errors.append(f"{name}: {old.get('error')} (waiting before retry)")
                mark(name, False, old.get('error'), old.get('saved') or old.get('failed_at'))
                return old.get('data'), old.get('saved')
        except Exception: old = None
    try:
        data = fetch()
        json.dump({'saved': time.time(), 'data': data}, open(path, 'w'))
        mark(name, True, 'updated')
        return data, time.time()
    except Exception as e:
        errors.append(f'{name}: {e}')
        mark(name, False, e, (old or {}).get('saved'))
        keep = dict(old or {}, failed_at=time.time(), error=str(e)[:200])
        json.dump(keep, open(path, 'w'))
        return keep.get('data'), keep.get('saved')

def av(params):
    if not AV_KEY: raise RuntimeError('no ALPHAVANTAGE_API_KEY secret set')
    wait = 13 - (time.time() - _av_calls['last'])        # free tier: max 5 calls/minute
    if _av_calls['n'] and wait > 0: time.sleep(wait)
    _av_calls['n'] += 1; _av_calls['last'] = time.time()
    url = 'https://www.alphavantage.co/query?' + urllib.parse.urlencode(dict(params, apikey=AV_KEY))
    txt = _get(url, 40)
    if params.get('datatype') == 'csv' or params.get('function') == 'EARNINGS_CALENDAR':
        if txt.lstrip().startswith('{'):
            j = json.loads(txt); raise RuntimeError(j.get('Information') or j.get('Note') or j.get('Error Message') or 'unexpected reply')
        return txt
    j = json.loads(txt)
    msg = j.get('Information') or j.get('Note') or j.get('Error Message')
    if msg and len(j) == 1: raise RuntimeError(msg[:160])
    return j

# ---------------- economic calendar ----------------
def ff_week(which):
    j = json.loads(_get(f'https://nfs.faireconomy.media/ff_calendar_{which}.json'))
    out = []
    for e in j:
        out.append({'time': e.get('date'), 'country': e.get('country'), 'title': e.get('title'), 'impact': e.get('impact'),
                    'forecast': e.get('forecast') or None, 'previous': e.get('previous') or None, 'actual': e.get('actual') or None,
                    'kind': 'econ', 'source': 'Forex Factory'})
    return out

def nyse_days(now, start, end):
    import pandas_market_calendars as mcal
    nyse = mcal.get_calendar('NYSE')
    d0, d1 = start.tz_convert('America/New_York').date(), end.tz_convert('America/New_York').date()
    sched = nyse.schedule(start_date=d0, end_date=d1)
    open_days = {d.date() for d in sched.index}
    out = []
    for d in pd.bdate_range(d0, d1):
        if d.date() not in open_days:
            out.append({'time': pd.Timestamp(d.date().isoformat() + 'T09:30:00', tz='America/New_York').isoformat(), 'country': 'USD',
                        'title': 'NYSE closed (holiday)', 'impact': 'Holiday', 'kind': 'holiday', 'source': 'NYSE calendar', 'all_day': True})
    for d, row in sched.iterrows():
        c = row.market_close.tz_convert('America/New_York')
        if c.hour < 16:
            out.append({'time': c.isoformat(), 'country': 'USD', 'title': f'NYSE early close ({c.strftime("%-I:%M %p")})',
                        'impact': 'Holiday', 'kind': 'holiday', 'source': 'NYSE calendar'})
    return out

# Official US schedules, used for days the Forex Factory week doesn't cover.
BLS_IMPACT = [(r'Employment Situation|Consumer Price Index', 'High'),
              (r'Producer Price Index|Job Openings|Employment Cost Index|Real Earnings|Productivity', 'Medium')]
BLS_FILE = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'bls.ics')   # optional saved copy of the official file
def bls_text():
    """BLS may block automated clients that give no way to contact the owner, so send BLS_CONTACT_EMAIL (a secret).
    If the download still fails, use tools/bls.ics when it is there."""
    contact = os.environ.get('BLS_CONTACT_EMAIL', '').strip()
    agent = f'bbg-board markets-monitor ({contact})' if contact else UA['User-Agent']
    try:
        req = urllib.request.Request('https://www.bls.gov/schedule/news_release/bls.ics', headers={'User-Agent': agent})
        with urllib.request.urlopen(req, timeout=25) as r:
            return r.read().decode('utf-8', 'replace')
    except Exception:
        if not os.path.exists(BLS_FILE): raise
        with open(BLS_FILE, encoding='utf-8', errors='replace') as fh:
            return fh.read()

def bls_schedule():
    txt = bls_text()
    out = []
    for block in txt.split('BEGIN:VEVENT')[1:]:
        lines = block.replace('\r\n ', '').replace('\n ', '').splitlines()
        f = {}
        for ln in lines:
            if ':' in ln:
                k, v = ln.split(':', 1); f[k.split(';')[0]] = (k, v.strip())
        if 'DTSTART' not in f or 'SUMMARY' not in f: continue
        k, v = f['DTSTART']
        try:
            if v.endswith('Z'): t = pd.Timestamp(v)
            elif 'TZID' in k or len(v) > 8: t = pd.Timestamp(v).tz_localize('America/New_York')
            else: t = pd.Timestamp(v + 'T0830').tz_localize('America/New_York')
        except Exception: continue
        title = f['SUMMARY'][1].replace('\\,', ',')
        imp = next((i for pat, i in BLS_IMPACT if re.search(pat, title, re.I)), 'Low')
        out.append({'time': t.isoformat(), 'country': 'USD', 'title': title, 'impact': imp, 'kind': 'econ', 'source': 'BLS schedule'})
    return out

MONTHS = {m: i for i, m in enumerate(['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'], 1)}
def fomc_schedule():
    page = _get('https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm')
    out = []
    for ym in re.finditer(r'(\d{4}) FOMC Meetings(.*?)(?=\d{4} FOMC Meetings|$)', page, re.S):
        year, body = int(ym.group(1)), ym.group(2)
        for mm in re.finditer(r'fomc-meeting__month[^>]*>\s*(?:<strong>)?([A-Za-z/]+)(?:</strong>)?\s*<.*?fomc-meeting__date[^>]*>\s*([\d\-–]+)(\*?)', body, re.S):
            parts = [x[:3].title() for x in mm.group(1).split('/')]; days = re.split(r'[-–]', mm.group(2))
            if not all(p_ in MONTHS for p_ in parts) or not days[-1].isdigit(): continue
            mon = MONTHS[parts[-1]] if len(days) > 1 and days[0].isdigit() and int(days[-1]) < int(days[0]) else MONTHS[parts[0]]
            d = pd.Timestamp(year=year, month=mon, day=int(days[-1]), hour=14, tz='America/New_York')
            out.append({'time': d.isoformat(), 'country': 'USD', 'title': 'FOMC rate decision & statement' + (' (with projections)' if mm.group(3) else ''),
                        'impact': 'High', 'kind': 'econ', 'source': 'Federal Reserve'})
            out.append({'time': (d + pd.Timedelta(minutes=30)).isoformat(), 'country': 'USD', 'title': 'FOMC press conference', 'impact': 'High', 'kind': 'econ', 'source': 'Federal Reserve'})
    return out

LARGE = set('AAPL MSFT NVDA AMZN GOOGL GOOG META AVGO TSLA BRK.B JPM V MA LLY UNH XOM JNJ WMT PG HD COST ORCL NFLX CRM AMD ADBE PEP KO MRK ABBV BAC WFC GS MS C '
            'CVX CSCO INTC QCOM TXN IBM MU AMAT LRCX NKE MCD DIS SBUX BA CAT DE GE HON UPS FDX LMT RTX T VZ TMUS PFE TMO ABT MDT AXP BLK SCHW PYPL UBER '
            'ADI PANW SNOW PLTR NOW INTU ISRG AMGN GILD BKNG LOW TGT CMG F GM'.split())
def earnings():
    txt = av({'function': 'EARNINGS_CALENDAR', 'horizon': '3month'})
    rows = []
    for r in csv.DictReader(io.StringIO(txt)):
        if r.get('symbol') in LARGE:
            rows.append({'symbol': r['symbol'], 'name': r.get('name'), 'date': r.get('reportDate'), 'estimate': r.get('estimate') or None,
                         'timing': r.get('timeOfTheDay') or None})
    return rows

NQ_COUNTRY = {'United States': 'USD', 'Euro Zone': 'EUR', 'Eurozone': 'EUR', 'Germany': 'EUR', 'France': 'EUR', 'Italy': 'EUR',
              'United Kingdom': 'GBP', 'Japan': 'JPY', 'Canada': 'CAD', 'Australia': 'AUD', 'New Zealand': 'NZD',
              'Switzerland': 'CHF', 'China': 'CNY'}
def nasdaq_day(day):
    """Nasdaq economic calendar for one date: actual, consensus and previous per release (times are GMT)."""
    req = urllib.request.Request(f'https://api.nasdaq.com/api/calendar/economicevents?date={day}',
                                 headers=dict(UA, Accept='application/json'))
    with urllib.request.urlopen(req, timeout=20) as r: j = json.loads(r.read().decode('utf-8', 'replace'))
    rows = ((j.get('data') or {}).get('rows')) or []
    out = []
    for r in rows:
        c = NQ_COUNTRY.get((r.get('country') or '').strip())
        if not c: continue
        g = (r.get('gmt') or '').strip()
        t = pd.Timestamp(f'{day}T{g}:00', tz='UTC') if re.fullmatch(r'\d{1,2}:\d{2}', g) else None
        clean = lambda v: (html.unescape(str(v)).strip() or None) if v not in (None, '', '-', '&nbsp;') else None
        out.append({'time': t.isoformat() if t is not None else None, 'day': day, 'country': c, 'title': html.unescape(r.get('eventName') or '').strip(),
                    'actual': clean(r.get('actual')), 'forecast': clean(r.get('consensus')), 'previous': clean(r.get('previous'))})
    return out

def _words(t):
    t = re.sub(r'\((?:[A-Za-z]{3}|Q\d)\)|\b(?:m/m|y/y|mom|yoy|q/q|sa|nsa)\b', ' ', t.lower())
    return {w for w in re.findall(r'[a-z0-9]+', t) if w not in {'the', 'of', 'and', 'us', 'final', 'prelim', 'flash'}}

def merge_actuals(events, nq):
    """Fill actual (and missing forecast/previous) on calendar events from Nasdaq rows: same country, same ET day, similar title."""
    by = {}
    for r in nq: by.setdefault((r['country'], r['day']), []).append(r)
    for e in events:
        if e.get('kind') not in (None, 'econ') or not e.get('time'): continue
        t = pd.Timestamp(e['time']); t = t.tz_convert('UTC') if t.tzinfo else t.tz_localize('UTC')
        cands = by.get((e.get('country'), t.tz_convert('America/New_York').date().isoformat()), [])
        best, score = None, 0.0
        w = _words(e.get('title') or '')
        for r in cands:
            rw = _words(r['title']); sc = len(w & rw) / max(1, len(w | rw))
            if r['time'] and abs((pd.Timestamp(r['time']) - t).total_seconds()) <= 1800: sc += 0.25
            if sc > score: best, score = r, sc
        if best and score >= 0.45:
            for k in ('actual', 'forecast', 'previous'):
                if best.get(k) and not e.get(k): e[k] = best[k]
            if best.get('actual'): e['actual_src'] = 'Nasdaq'
    return events

def guess_impact(t):
    if re.search(r'nonfarm|payroll|unemployment rate|\bcpi\b|consumer price|\bgdp\b|retail sales|fomc|fed interest rate|\bpce\b|ism (manufacturing|services|non)', t, re.I): return 'High'
    if re.search(r'\bppi\b|producer price|jobless|jolts|\bpmi\b|confidence|sentiment|durable|housing starts|home sales|industrial production|adp|trade balance', t, re.I): return 'Medium'
    return 'Low'

def _num(v):
    if not v: return None
    m = re.search(r'-?\d+(?:\.\d+)?', str(v).replace(',', ''))
    if not m: return None
    x = float(m.group()); u = str(v).strip()[-1:].upper()
    return x * {'K': 1e3, 'M': 1e6, 'B': 1e9, 'T': 1e12}.get(u, 1)

def add_surprise(e):
    a, f = _num(e.get('actual')), _num(e.get('forecast'))
    if a is None or f is None: return
    e['surprise'] = 'above' if a > f else 'below' if a < f else 'inline'
    p = _num(e.get('previous'))
    if p is not None: e['vs_prev'] = 'up' if a > p else 'down' if a < p else 'flat'

def build_calendar(now, errors):
    start, end = now - pd.Timedelta(days=1), now + pd.Timedelta(days=7)
    events = []
    for which, ttl in (('thisweek', 1),):   # the feed publishes the current week (Sun–Sat) only
        data, _ = cached('ff_' + which, ttl, lambda w=which: ff_week(w), errors)
        events += data or []
    ff_days = {pd.Timestamp(e['time']).tz_convert('America/New_York').date() for e in events if e.get('time')}
    ff_lo, ff_hi = (min(ff_days), max(ff_days)) if ff_days else (None, None)
    for name, fn in (('bls_schedule', bls_schedule), ('fomc_schedule', fomc_schedule)):
        data, _ = cached(name, 24, fn, errors)
        for e in data or []:
            d = pd.Timestamp(e['time']).tz_convert('America/New_York').date()
            if ff_lo is None or not (ff_lo <= d <= ff_hi): events.append(e)   # only where Forex Factory has no coverage
    try: events += nyse_days(now, start, end)
    except Exception as e: errors.append(f'nyse holidays: {e}')
    ern, src = None, 'Alpha Vantage'
    if FH_KEY:
        ern, _ = cached('fh_earnings', 1, lambda: finnhub_earnings(now), errors, retry_hours=1); src = 'Finnhub'
    if not ern:
        ern, _ = cached('av_earnings', 24, earnings, errors); src = 'Alpha Vantage'
    for r in ern or []:
        when = {'pre-market': 'T08:00:00', 'post-market': 'T16:05:00'}.get((r.get('timing') or '').lower(), 'T12:00:00')
        events.append({'time': pd.Timestamp(r['date'] + when, tz='America/New_York').isoformat(), 'country': 'USD',
                       'title': f"{r['symbol']} earnings" + (f" (est. EPS {r['estimate']})" if r.get('estimate') else ''),
                       'impact': 'Earnings', 'kind': 'earnings', 'source': src, 'symbol': r['symbol'],
                       'forecast': None if r.get('estimate') is None else f"{float(r['estimate']):.2f}",
                       'actual': None if r.get('actual') is None else f"{float(r['actual']):.2f}",
                       'timing': r.get('timing'), 'all_day': not r.get('timing')})
    # actual results + consensus: Nasdaq calendar, yesterday..today refreshed each run, later days 6h
    nq, et_now = [], now.tz_convert('America/New_York').normalize()
    failed = 0
    for i in range(-1, 8):
        day = (et_now + pd.Timedelta(days=i)).date().isoformat()
        n_err = len(errors)
        data, _ = cached('nasdaq_' + day, 0.15 if i <= 0 else 6, lambda d=day: nasdaq_day(d), errors, retry_hours=1)
        nq += data or []
        failed = failed + 1 if len(errors) > n_err else 0
        if failed >= 2: break                  # two days in a row: source down or refusing us, don't hammer it
    have = {(e.get('country'), pd.Timestamp(e['time']).tz_convert('America/New_York').date()) for e in events if e.get('kind') in (None, 'econ') and e.get('time')}
    events = merge_actuals(events, nq)
    for r in nq:   # US releases on days no other source covers (e.g. beyond the Forex Factory week)
        if re.search(r'fomc|fed interest rate|fed press|fed monetary policy', r['title'], re.I): continue   # official Fed calendar covers these
        if r['country'] == 'USD' and r['time'] and (r['country'], pd.Timestamp(r['time']).tz_convert('America/New_York').date()) not in have:
            events.append({'time': r['time'], 'country': 'USD', 'title': r['title'], 'impact': guess_impact(r['title']), 'kind': 'econ', 'source': 'Nasdaq',
                           'actual': r['actual'], 'forecast': r['forecast'], 'previous': r['previous']})
    for e in events: add_surprise(e)
    seen, keep = set(), []
    for e in events:
        try: t = pd.Timestamp(e['time']).tz_convert('UTC') if pd.Timestamp(e['time']).tzinfo else pd.Timestamp(e['time'], tz='UTC')
        except Exception: continue
        if not (start <= t <= end): continue
        k = (e['title'], e.get('country'), t.isoformat())
        if k in seen: continue
        seen.add(k); e['time'] = t.isoformat(); keep.append(e)
    keep.sort(key=lambda e: e['time'])
    return {'from': start.isoformat(), 'to': end.isoformat(), 'events': keep,
            'note': 'Economic events: Forex Factory calendar for the current week (with forecasts); later days from the Nasdaq economic calendar and the Fed FOMC calendar. Actuals for released data: Nasdaq economic calendar when reachable, else official series via Alpha Vantage (CPI, payrolls, unemployment, GDP); compared with the forecast. Earnings: Alpha Vantage, large caps. Holidays: NYSE.'}

# ---------------- latest US data (Alpha Vantage) ----------------
def av_indicators(skip=()):
    """Alpha Vantage series not already covered (by Massive)."""
    out, failed = [], []
    def add(name, value, unit, date, prev, note):
        out.append({'name': name, 'value': round(value, 2), 'unit': unit, 'date': date, 'prev': None if prev is None else round(prev, 2), 'note': note})
    def series(fn, **kw):
        j = av(dict({'function': fn}, **kw))
        d = [(x['date'], float(x['value'])) for x in j.get('data', []) if x.get('value') not in ('.', '', None)]
        if not d: raise RuntimeError(f'{fn}: empty')
        return d
    def cpi():
        d = series('CPI', interval='monthly')
        if len(d) > 13: add('CPI inflation (YoY)', (d[0][1] / d[12][1] - 1) * 100, '%', d[0][0], (d[1][1] / d[13][1] - 1) * 100, 'BLS CPI-U, all items')
    def unemp():
        d = series('UNEMPLOYMENT'); add('Unemployment rate', d[0][1], '%', d[0][0], d[1][1], 'BLS')
    def nfp():
        d = series('NONFARM_PAYROLL')
        if len(d) > 2: add('Nonfarm payrolls (change)', d[0][1] - d[1][1], 'K', d[0][0], d[1][1] - d[2][1], 'BLS, thousands')
    def retail():
        d = series('RETAIL_SALES')
        if len(d) > 2: add('Retail sales (MoM)', (d[0][1] / d[1][1] - 1) * 100, '%', d[0][0], (d[1][1] / d[2][1] - 1) * 100, 'Census')
    def ff():
        d = series('FEDERAL_FUNDS_RATE', interval='monthly'); add('Fed funds effective rate', d[0][1], '%', d[0][0], d[1][1], 'Monthly average')
    def gdp():
        d = series('REAL_GDP', interval='quarterly')
        if len(d) > 2: add('Real GDP (QoQ, annualized)', ((d[0][1] / d[1][1]) ** 4 - 1) * 100, '%', d[0][0], ((d[1][1] / d[2][1]) ** 4 - 1) * 100, 'BEA')
    for name, f in (('CPI inflation (YoY)', cpi), ('Unemployment rate', unemp), ('Nonfarm payrolls (change)', nfp),
                    ('Retail sales (MoM)', retail), ('Fed funds effective rate', ff), ('Real GDP (QoQ, annualized)', gdp)):
        if name in skip: continue
        try: f()
        except Exception as e: failed.append(f'{name}: {str(e)[:80]}')
    return out, failed

ORDER = ['CPI inflation (YoY)', 'Core CPI (YoY)', 'PCE inflation (YoY)', 'Core PCE (YoY)', 'Unemployment rate', 'Nonfarm payrolls (change)',
         'Avg hourly earnings (YoY)', 'Job openings (JOLTS)', 'Retail sales (MoM)', 'Real GDP (QoQ, annualized)', 'Fed funds effective rate', 'Fed funds target range']

def indicators():
    """Massive (/fed/v1) for inflation, labour and the fed funds rate; Alpha Vantage for payrolls, retail sales and GDP
    (and for anything Massive could not give)."""
    import massive
    items = []
    if massive.key():
        try:
            items = massive.indicators()
            for i in items: i['src'] = 'Massive'
            mark('massive_econ', True, f'{len(items)} series')
        except Exception as e: mark('massive_econ', False, str(e)[:160]); print('massive economic data:', e)
    else: mark('massive_econ', None, 'MASSIVE_API_KEY secret not set')
    if AV_KEY:
        extra, failed = av_indicators({i['name'] for i in items})
        for i in extra: i['src'] = 'Alpha Vantage'
        items += extra
        mark('av_indicators', bool(extra) or not failed, f'{len(extra)} series' + ('; failed ' + '; '.join(failed) if failed else ''))
    else: mark('av_indicators', None, 'ALPHAVANTAGE_API_KEY secret not set')
    if not items: raise RuntimeError('no economic data (needs MASSIVE_API_KEY and/or ALPHAVANTAGE_API_KEY)')
    items.sort(key=lambda i: ORDER.index(i['name']) if i['name'] in ORDER else 99)
    return items

# ---------------- news ----------------
def _clean(s, n=280):
    s = html.unescape(re.sub(r'<[^>]+>', ' ', s or '')); s = re.sub(r'\s+', ' ', s).strip()
    return s[:n] + ('…' if len(s) > n else '')

GN = 'https://news.google.com/rss/search?hl=en-US&gl=US&ceid=US:en&q='
RSS = [  # (source label, url): publisher RSS where offered; Google News search where the publisher has none (AP, Reuters)
    ('CNBC', 'https://www.cnbc.com/id/100003114/device/rss/rss.html'),                 # top news
    ('CNBC', 'https://www.cnbc.com/id/20910258/device/rss/rss.html'),                  # economy
    ('CNBC', 'https://www.cnbc.com/id/10000664/device/rss/rss.html'),                  # finance
    ('Financial Times', 'https://www.ft.com/markets?format=rss'),
    ('Financial Times', 'https://www.ft.com/global-economy?format=rss'),
    ('New York Times', 'https://rss.nytimes.com/services/xml/rss/nyt/Business.xml'),
    ('New York Times', 'https://rss.nytimes.com/services/xml/rss/nyt/Economy.xml'),
    ('Wall Street Journal', GN + urllib.parse.quote('when:2d site:wsj.com (markets OR economy OR stocks OR Fed OR business)')),
    ('MarketWatch', 'https://feeds.content.dowjones.io/public/rss/mw_topstories'),
    ('AP', GN + urllib.parse.quote('when:2d site:apnews.com (business OR economy OR markets OR stocks OR Fed)')),
    ('Reuters', GN + urllib.parse.quote('when:2d site:reuters.com (markets OR economy OR stocks OR Fed OR business)')),
    ('Yahoo Finance', 'https://feeds.finance.yahoo.com/rss/2.0/headline?s=%5EGSPC,%5EDJI,%5EIXIC&region=US&lang=en-US'),
    ('Federal Reserve', 'https://www.federalreserve.gov/feeds/press_all.xml'),
]
SUFFIX = re.compile(r'\s[-–|]\s(Reuters|AP News|The Associated Press|Associated Press|WSJ|The Wall Street Journal)\s*$', re.I)

def rss(name, url):
    root = ET.fromstring(_get(url).encode('utf-8'))
    out = []
    for it in root.iter('item'):
        g = lambda tag: (it.findtext(tag) or '').strip()
        try: t = parsedate_to_datetime(g('pubDate')).isoformat()
        except Exception: t = None
        title = SUFFIX.sub('', _clean(g('title'), 220))
        via = 'Google News' if 'news.google.com' in url else name
        summ = '' if via == 'Google News' else _clean(g('description'))   # Google News descriptions just repeat the title
        out.append({'title': title, 'url': g('link'), 'source': name, 'time': t, 'summary': summ, 'feed': via})
    return out[:15]

def finnhub_news():
    j = json.loads(_get('https://finnhub.io/api/v1/news?category=general&token=' + urllib.parse.quote(FH_KEY)))
    if isinstance(j, dict): raise RuntimeError(j.get('error') or 'unexpected reply')
    return [{'title': html.unescape(n.get('headline') or '').strip(), 'url': n.get('url'), 'source': (n.get('source') or 'Finnhub').strip(),
             'time': pd.Timestamp(n['datetime'], unit='s', tz='UTC').isoformat() if n.get('datetime') else None,
             'summary': _clean(n.get('summary'))} for n in j[:60] if n.get('headline')]

def finnhub_earnings(now):
    a, b = (now - pd.Timedelta(days=1)).date().isoformat(), (now + pd.Timedelta(days=8)).date().isoformat()
    j = json.loads(_get(f'https://finnhub.io/api/v1/calendar/earnings?from={a}&to={b}&token=' + urllib.parse.quote(FH_KEY)))
    hours = {'bmo': 'pre-market', 'amc': 'post-market'}
    return [{'symbol': r['symbol'], 'name': r['symbol'], 'date': r.get('date'), 'estimate': r.get('epsEstimate'), 'actual': r.get('epsActual'),
             'timing': hours.get(r.get('hour'))} for r in j.get('earningsCalendar', []) if r.get('symbol') in LARGE]

def build_news(errors):
    items, failed = [], []
    if FH_KEY:
        try: x = finnhub_news(); items += x; mark('finnhub_news', True, f'{len(x)} headlines')
        except Exception as e: failed.append(f'Finnhub ({str(e)[:60]})'); mark('finnhub_news', False, e)
    else: mark('finnhub_news', None, 'FINNHUB_API_KEY secret not set')
    bad_rss = 0
    for name, url in RSS:
        try: items += rss(name, url)
        except Exception as e: failed.append(f'{name} ({str(e)[:60]})'); bad_rss += 1
    bad_names = ', '.join(f.split(' (')[0] for f in failed if not f.startswith('Finnhub'))
    mark('rss', bad_rss < len(RSS), f'{len(RSS) - bad_rss} of {len(RSS)} feeds' + (': failed ' + bad_names if bad_rss else ''))
    if failed: errors.append('news feeds unavailable: ' + '; '.join(failed))
    seen, keep = set(), []
    for n in items:
        k = re.sub(r'\W+', '', (n.get('title') or '').lower())[:80]
        if not k or k in seen or not (n.get('url') or '').startswith(('http://', 'https://')): continue
        seen.add(k); keep.append(n)
    keep.sort(key=lambda n: n.get('time') or '', reverse=True)
    return keep[:120]

# Calendar titles (Forex Factory / Nasdaq wording) -> Alpha Vantage indicator name, value format
AV_MATCH = [(r'^(?:cpi y/y|consumer price index \(yoy\)|cpi \(yoy\))', 'CPI inflation (YoY)', lambda v: f'{v:.1f}%'),
            (r'^unemployment rate', 'Unemployment rate', lambda v: f'{v:.1f}%'),
            (r'non-?farm (?:employment change|payrolls)$|^nonfarm payrolls', 'Nonfarm payrolls (change)', lambda v: f'{v:.0f}K'),
            (r'^(?:advance |prelim |final )?gdp q/q|^gdp \(qoq\)|^gdp growth rate', 'Real GDP (QoQ, annualized)', lambda v: f'{v:.1f}%')]

def _released_since(events, now, saved):
    """True if a release the indicators cover has come out since the indicator cache was saved."""
    for e in events:
        if e.get('country') != 'USD' or e.get('actual'): continue
        t = pd.Timestamp(e['time'])
        if t <= now - pd.Timedelta(minutes=60) and (saved is None or t.timestamp() > saved) and any(re.search(p, e['title'], re.I) for p, _, _ in AV_MATCH): return True
    return False

def av_actuals(events, items, now):
    """Fill actual for released US events from the official series (only when the series' latest
    observation is the period that release reports: <=55 days before a monthly release, <=190 for GDP estimates)."""
    by = {i['name']: i for i in items or []}
    for e in events:
        if e.get('country') != 'USD' or e.get('actual') or pd.Timestamp(e['time']) > now: continue
        for pat, name, fmt in AV_MATCH:
            it = by.get(name)
            if it and re.search(pat, e['title'], re.I):
                lag = (pd.Timestamp(e['time']).tz_convert(None) - pd.Timestamp(it['date'])).days
                if 0 < lag <= (190 if 'GDP' in name else 55):
                    e['actual'] = fmt(it['value']); e['actual_src'] = (it.get('src') or 'Alpha Vantage') + ' (official series)'; add_surprise(e)
                break

def build_all(now, errors):
    out = {'calendar': build_calendar(now, errors), 'news': build_news(errors)}
    ttl = 24
    try:
        old = json.load(open(os.path.join(CACHE, 'econ_indicators.json')))
        if old.get('saved') and _released_since(out['calendar']['events'], now, old['saved']): ttl = 0
    except Exception: pass
    data, saved = cached('econ_indicators', ttl, indicators, errors)
    av_actuals(out['calendar']['events'], data, now)
    out['indicators'] = {'items': data or [], 'saved': pd.Timestamp(saved, unit='s', tz='UTC').isoformat() if saved else None,
                         'source': ' + '.join(sorted({i.get('src') or 'Alpha Vantage' for i in data or []})) + ' economic data (BLS, BEA, Census, Federal Reserve)'}
    out['av'] = {'key_present': bool(AV_KEY), 'calls_this_run': _av_calls['n']}
    return out
