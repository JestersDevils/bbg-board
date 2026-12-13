"""Economic calendar, earnings, latest US data and top news for market.json.

Sources (each optional; failures are reported, never fatal):
  * Economic calendar: Forex Factory weekly calendar feed (nfs.faireconomy.media), this week + next week.
  * NYSE holidays/early closes: pandas_market_calendars.
  * Alpha Vantage (needs ALPHAVANTAGE_API_KEY; free key = 25 calls/day, so results are cached):
      NEWS_SENTIMENT (top market news, every 3 h), EARNINGS_CALENDAR (daily),
      CPI / UNEMPLOYMENT / NONFARM_PAYROLL / RETAIL_SALES / FEDERAL_FUNDS_RATE / REAL_GDP (daily).
  * RSS headlines: CNBC, MarketWatch, Yahoo Finance, Federal Reserve.
"""
import csv, io, json, os, time, re, html, urllib.request, urllib.parse
import xml.etree.ElementTree as ET
from email.utils import parsedate_to_datetime
import pandas as pd

UA = {'User-Agent': 'Mozilla/5.0 (markets-monitor; +https://github.com/JestersDevils/bbg-board)'}
CACHE = os.environ.get('MM_CACHE_DIR', '.cache')
AV_KEY = os.environ.get('ALPHAVANTAGE_API_KEY', '').strip()
_av_calls = {'n': 0, 'last': 0.0}

def _get(url, timeout=25):
    with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=timeout) as r:
        return r.read().decode('utf-8', 'replace')

def cached(name, ttl_hours, fetch, errors):
    """Return cached value if fresh; else fetch, store, return. On failure fall back to any cached copy."""
    os.makedirs(CACHE, exist_ok=True)
    path = os.path.join(CACHE, name + '.json')
    old = None
    if os.path.exists(path):
        try:
            old = json.load(open(path))
            if time.time() - old['saved'] < ttl_hours * 3600: return old['data'], old['saved']
        except Exception: old = None
    try:
        data = fetch()
        json.dump({'saved': time.time(), 'data': data}, open(path, 'w'))
        return data, time.time()
    except Exception as e:
        errors.append(f'{name}: {e}')
        return (old['data'], old['saved']) if old else (None, None)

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

def build_calendar(now, errors):
    start, end = now - pd.Timedelta(days=1), now + pd.Timedelta(days=7)
    events = []
    for which, ttl in (('thisweek', 1),):   # the feed publishes the current week (Sun–Sat) only
        data, _ = cached('ff_' + which, ttl, lambda w=which: ff_week(w), errors)
        events += data or []
    try: events += nyse_days(now, start, end)
    except Exception as e: errors.append(f'nyse holidays: {e}')
    ern, _ = cached('av_earnings', 24, earnings, errors)
    for r in ern or []:
        when = {'pre-market': 'T08:00:00', 'post-market': 'T16:05:00'}.get((r.get('timing') or '').lower(), 'T12:00:00')
        events.append({'time': pd.Timestamp(r['date'] + when, tz='America/New_York').isoformat(), 'country': 'USD',
                       'title': f"{r['symbol']} earnings" + (f" (est. EPS {r['estimate']})" if r.get('estimate') else ''),
                       'impact': 'Earnings', 'kind': 'earnings', 'source': 'Alpha Vantage', 'symbol': r['symbol'],
                       'timing': r.get('timing'), 'all_day': not r.get('timing')})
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
            'note': 'Economic events: Forex Factory calendar for the current week (Sun–Sat); next week\'s events appear from Sunday. Earnings: Alpha Vantage, large caps, full 7 days. Holidays: NYSE.'}

# ---------------- latest US data (Alpha Vantage) ----------------
def indicators():
    def series(fn, **kw):
        j = av(dict({'function': fn}, **kw))
        d = [(x['date'], float(x['value'])) for x in j.get('data', []) if x.get('value') not in ('.', '', None)]
        if not d: raise RuntimeError(f'{fn}: empty')
        return d, j.get('unit')
    out = []
    def add(name, value, unit, date, prev, note):
        out.append({'name': name, 'value': round(value, 2), 'unit': unit, 'date': date, 'prev': None if prev is None else round(prev, 2), 'note': note})
    d, _ = series('CPI', interval='monthly')
    if len(d) > 13: add('CPI inflation (YoY)', (d[0][1] / d[12][1] - 1) * 100, '%', d[0][0], (d[1][1] / d[13][1] - 1) * 100, 'BLS CPI-U, all items')
    d, _ = series('UNEMPLOYMENT')
    add('Unemployment rate', d[0][1], '%', d[0][0], d[1][1], 'BLS')
    d, _ = series('NONFARM_PAYROLL')
    if len(d) > 2: add('Nonfarm payrolls (change)', d[0][1] - d[1][1], 'K', d[0][0], d[1][1] - d[2][1], 'BLS, thousands')
    d, _ = series('RETAIL_SALES')
    if len(d) > 2: add('Retail sales (MoM)', (d[0][1] / d[1][1] - 1) * 100, '%', d[0][0], (d[1][1] / d[2][1] - 1) * 100, 'Census')
    d, _ = series('FEDERAL_FUNDS_RATE', interval='monthly')
    add('Fed funds effective rate', d[0][1], '%', d[0][0], d[1][1], 'Monthly average')
    d, _ = series('REAL_GDP', interval='quarterly')
    if len(d) > 2: add('Real GDP (QoQ, annualized)', ((d[0][1] / d[1][1]) ** 4 - 1) * 100, '%', d[0][0], ((d[1][1] / d[2][1]) ** 4 - 1) * 100, 'BEA')
    return out

# ---------------- news ----------------
def _clean(s, n=280):
    s = html.unescape(re.sub(r'<[^>]+>', ' ', s or '')); s = re.sub(r'\s+', ' ', s).strip()
    return s[:n] + ('…' if len(s) > n else '')

def av_news():
    j = av({'function': 'NEWS_SENTIMENT', 'topics': 'financial_markets', 'sort': 'LATEST', 'limit': '50'})
    out = []
    for a in j.get('feed', [])[:40]:
        t = pd.Timestamp(a['time_published'], tz='America/New_York') if a.get('time_published') else None
        out.append({'title': _clean(a.get('title'), 200), 'url': a.get('url'), 'source': a.get('source'), 'time': t.isoformat() if t is not None else None,
                    'summary': _clean(a.get('summary')), 'sentiment': a.get('overall_sentiment_label'), 'feed': 'Alpha Vantage'})
    return out

RSS = [('CNBC', 'https://www.cnbc.com/id/100003114/device/rss/rss.html'),
       ('MarketWatch', 'https://feeds.content.dowjones.io/public/rss/mw_topstories'),
       ('Yahoo Finance', 'https://feeds.finance.yahoo.com/rss/2.0/headline?s=%5EGSPC,%5EDJI,%5EIXIC&region=US&lang=en-US'),
       ('Federal Reserve', 'https://www.federalreserve.gov/feeds/press_all.xml')]
def rss(name, url):
    root = ET.fromstring(_get(url).encode('utf-8'))
    out = []
    for it in root.iter('item'):
        g = lambda tag: (it.findtext(tag) or '').strip()
        try: t = parsedate_to_datetime(g('pubDate')).isoformat()
        except Exception: t = None
        out.append({'title': _clean(g('title'), 200), 'url': g('link'), 'source': name, 'time': t, 'summary': _clean(g('description')), 'feed': name})
    return out[:25]

def build_news(errors):
    items = []
    data, _ = cached('av_news', 3, av_news, errors)
    items += data or []
    for name, url in RSS:
        try: items += rss(name, url)
        except Exception as e: errors.append(f'news {name}: {e}')
    seen, keep = set(), []
    for n in items:
        k = re.sub(r'\W+', '', (n.get('title') or '').lower())[:80]
        if not k or k in seen or not (n.get('url') or '').startswith(('http://', 'https://')): continue
        seen.add(k); keep.append(n)
    keep.sort(key=lambda n: n.get('time') or '', reverse=True)
    return keep[:60]

def build_all(now, errors):
    out = {'calendar': build_calendar(now, errors), 'news': build_news(errors)}
    data, saved = cached('av_indicators', 24, indicators, errors)
    out['indicators'] = {'items': data or [], 'saved': pd.Timestamp(saved, unit='s', tz='UTC').isoformat() if saved else None,
                         'source': 'Alpha Vantage economic indicators (BLS, BEA, Census, Federal Reserve)'}
    out['av'] = {'key_present': bool(AV_KEY), 'calls_this_run': _av_calls['n']}
    return out
