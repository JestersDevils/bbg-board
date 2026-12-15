"""CDS data for the Sovereign CDS and Mega-cap CDS windows, from the MacroFinance API (api.macrofinance.ai).

Key: GitHub secret MACROFINANCE_API_KEY, sent only as the api_key parameter to api.macrofinance.ai and never written
to the site or the log. Reference: https://macrofinance.ai/financial-data/api/

Plan limits (from the reference): a free account has only /api/security_history and /api/macro_data, 50 requests a
month. The credit tables used here (/api/securities_movers?asset_class=credit, /api/global_risk) need a trial or paid
plan; on a free plan they answer 403 and the windows say so. To protect the monthly allowance this module:
  * refreshes at most once a day (cache in .cache/), waiting 7 days after a "plan lacks this data" answer, and
  * never makes more calls in a calendar month than MACROFINANCE_MONTHLY_LIMIT (default 45).

Output shape (what the page expects):
  {'source': str, 'sovereign': [row], 'corporate': [row], 'note': str}
  row = {'name', 'ticker', 'tenor', 'value_bp', 'chg_bp' (1 day), 'chg_1w_bp', 'chg_1m_bp',
         'trend': [[iso_date, bp], ...] (oldest first), 'as_of': iso timestamp}
"""
import datetime as dt, json, os, re, time, urllib.error, urllib.parse, urllib.request
from status import mark

BASE = 'https://api.macrofinance.ai'
CACHE = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '.cache')
KEY = os.environ.get('MACROFINANCE_API_KEY', '').strip()
MONTHLY = int(os.environ.get('MACROFINANCE_MONTHLY_LIMIT') or 45)

COUNTRIES = {'united states', 'usa', 'us', 'germany', 'united kingdom', 'uk', 'france', 'italy', 'spain', 'portugal', 'greece', 'ireland',
             'netherlands', 'belgium', 'austria', 'finland', 'sweden', 'denmark', 'norway', 'switzerland', 'japan', 'china', 'korea',
             'south korea', 'republic of korea', 'india', 'indonesia', 'philippines', 'malaysia', 'thailand', 'vietnam', 'singapore',
             'hong kong', 'australia', 'new zealand', 'canada', 'brazil', 'mexico', 'chile', 'colombia', 'peru', 'argentina', 'panama',
             'uruguay', 'turkey', 'turkiye', 'south africa', 'egypt', 'morocco', 'nigeria', 'russia', 'saudi arabia', 'qatar',
             'abu dhabi', 'dubai', 'israel', 'poland', 'hungary', 'czech republic', 'romania', 'croatia', 'ukraine', 'kazakhstan'}
# Mega-cap CDS window: these names first (in this order), then the 10 largest US-listed companies by market cap.
WATCH = ['MSFT', 'ORCL', 'AAPL', 'META', 'GOOGL', 'CRWV', 'TSLA', 'SPACEX']
# ticker -> (display name, names MacroFinance may use; matched as whole words, ignoring - . ' &)
MEGACAPS = {'MSFT': ('Microsoft', ['microsoft']), 'ORCL': ('Oracle', ['oracle']), 'AAPL': ('Apple', ['apple']),
            'META': ('Meta Platforms', ['meta platforms', 'meta', 'facebook']), 'GOOGL': ('Alphabet (Google)', ['alphabet', 'google']),
            'CRWV': ('CoreWeave', ['coreweave', 'core weave']), 'TSLA': ('Tesla', ['tesla']),
            'SPACEX': ('SpaceX', ['spacex', 'space exploration technologies']),
            'NVDA': ('Nvidia', ['nvidia']), 'AMZN': ('Amazon', ['amazoncom', 'amazon']), 'AVGO': ('Broadcom', ['broadcom']),
            'TSM': ('Taiwan Semiconductor', ['taiwan semiconductor']), 'BRK-B': ('Berkshire Hathaway', ['berkshire hathaway', 'berkshire']),
            'LLY': ('Eli Lilly', ['eli lilly', 'lilly']), 'JPM': ('JPMorgan Chase', ['jpmorgan', 'jp morgan']),
            'WMT': ('Walmart', ['walmart']), 'V': ('Visa', ['visa']), 'MA': ('Mastercard', ['mastercard']),
            'XOM': ('Exxon Mobil', ['exxon']), 'NFLX': ('Netflix', ['netflix']), 'COST': ('Costco', ['costco']),
            'PLTR': ('Palantir', ['palantir']), 'JNJ': ('Johnson & Johnson', ['johnson johnson', 'johnson  johnson']),
            'HD': ('Home Depot', ['home depot']), 'ABBV': ('AbbVie', ['abbvie']), 'BAC': ('Bank of America', ['bank of america'])}
TOP_N = 10
# Sovereign CDS window: the G10 countries, in this order (names as MacroFinance may write them, lower case)
G10 = [('United States', {'united states', 'usa', 'us', 'united states of america'}), ('United Kingdom', {'united kingdom', 'uk', 'great britain'}),
       ('Germany', {'germany'}), ('France', {'france'}), ('Italy', {'italy'}), ('Japan', {'japan'}), ('Canada', {'canada'}),
       ('Belgium', {'belgium'}), ('Netherlands', {'netherlands', 'the netherlands'}), ('Sweden', {'sweden'}), ('Switzerland', {'switzerland'})]

class PlanError(Exception): pass

# ---------- monthly call budget ----------
def _budget_path(): return os.path.join(CACHE, 'macrofinance_calls.json')
def calls_this_month():
    m = dt.datetime.utcnow().strftime('%Y-%m')
    try:
        j = json.load(open(_budget_path()))
        return j['n'] if j.get('month') == m else 0
    except Exception: return 0
def _count_call():
    os.makedirs(CACHE, exist_ok=True)
    json.dump({'month': dt.datetime.utcnow().strftime('%Y-%m'), 'n': calls_this_month() + 1}, open(_budget_path(), 'w'))

def api(path, **params):
    if calls_this_month() >= MONTHLY:
        raise RuntimeError(f'monthly MacroFinance budget used ({MONTHLY} calls); next refresh next month')
    params['api_key'] = KEY
    req = urllib.request.Request(f'{BASE}{path}?{urllib.parse.urlencode(params)}', headers={'Accept': 'application/json', 'User-Agent': 'bbg-board-build'})
    _count_call()
    try:
        with urllib.request.urlopen(req, timeout=30) as r: j = json.load(r)
    except urllib.error.HTTPError as e:           # never echo the URL: it holds the key
        msg = e.read()[:200].decode('utf-8', 'replace').replace(KEY or '\0', '***').strip()
        if e.code == 403: raise PlanError(f'HTTP 403: your MacroFinance plan does not include {path} (trial or paid plan needed). {msg}') from None
        if e.code == 429: raise RuntimeError('HTTP 429: MacroFinance monthly request limit reached') from None
        raise RuntimeError(f'HTTP {e.code} from {path}: {msg}') from None
    if isinstance(j, dict) and j.get('status') is False:
        raise RuntimeError(f"{path}: {str(j.get('message') or j.get('error') or j)[:200]}")
    return j.get('data') if isinstance(j, dict) and 'data' in j else j

# ---------- tolerant parsing (field names are not in the reference) ----------
def _rows(data):
    if isinstance(data, list): return [r for r in data if isinstance(r, dict)]
    if isinstance(data, dict):
        for v in data.values():
            if isinstance(v, list) and v and isinstance(v[0], dict): return [r for r in v if isinstance(r, dict)]
            if isinstance(v, dict):
                rs = _rows(v)
                if rs: return rs
    return []

def _pick(r, *names, num=False):
    low = {k.lower(): k for k in r}
    for n in names:
        k = low.get(n)
        if k is not None and r[k] not in (None, ''):
            if not num: return r[k]
            try: return float(r[k])
            except (TypeError, ValueError): pass
    return None

def _row(r, as_of):
    name = _pick(r, 'name', 'security', 'security_name', 'description', 'title', 'label', 'issuer', 'entity') or ''
    tick = _pick(r, 'ticker', 'code', 'symbol', 'symbid', 'secid') or ''
    val = _pick(r, 'value_bp', 'spread_bp', 'last', 'value', 'close', 'level', 'spread', 'price', num=True)
    d1 = _pick(r, 'chg_bp', 'change_bp', 'chg_1d', 'change_1d', 'd1', '1d', 'change', 'chg', 'move', num=True)
    w1 = _pick(r, 'chg_1w_bp', 'chg_1w', 'change_1w', 'w1', '1w', 'wtd', num=True)
    m1 = _pick(r, 'chg_1m_bp', 'chg_1m', 'change_1m', 'm1', '1m', 'mtd', num=True)
    # MacroFinance's credit table gives changes in percent (chg_pct = 1 day, ret_1w, ret_1m): turn them into bp moves
    def bp_from_pct(p): return None if p is None or val is None or p <= -100 else round(val - val / (1 + p / 100), 2)
    if d1 is None: d1 = bp_from_pct(_pick(r, 'chg_pct', 'change_pct', 'pct_1d', num=True))
    if w1 is None: w1 = bp_from_pct(_pick(r, 'ret_1w', 'pct_1w', num=True))
    if m1 is None: m1 = bp_from_pct(_pick(r, 'ret_1m', 'pct_1m', num=True))
    tenor = _pick(r, 'tenor', 'maturity') or (re.search(r'\b(\d{1,2}Y)\b', f'{name} {tick}', re.I) or [None, '5Y'])[1]
    when = _pick(r, 'date', 'as_of', 'asof', 'time', 'timestamp', 'updated') or as_of
    return {'name': str(name).strip() or str(tick), 'ticker': str(tick), 'tenor': str(tenor).upper(), 'value_bp': val,
            'chg_bp': d1, 'chg_1w_bp': w1, 'chg_1m_bp': m1, 'trend': _trend(r.get('trend')), 'as_of': str(when)}

def _trend(t):
    """Sparkline points [[label, value], ...] from a list of numbers, [date, value] pairs or {date, value} dicts."""
    if isinstance(t, str):
        try: t = json.loads(t)
        except Exception: return []
    if isinstance(t, dict): t = t.get('data') or t.get('values') or list(t.items())
    out = []
    for i, p in enumerate(t if isinstance(t, list) else []):
        if isinstance(p, (int, float)): out.append([i, float(p)])
        elif isinstance(p, (list, tuple)) and len(p) >= 2:
            try: out.append([p[0], float(p[1])])
            except (TypeError, ValueError): pass
        elif isinstance(p, dict):
            v = _pick(p, 'value', 'close', 'last', 'v', 'y', num=True)
            if v is not None: out.append([_pick(p, 'date', 'd', 'x', 't') or i, v])
    return out[-60:]

def _is_cds(r):
    s = f"{r['name']} {r['ticker']}".lower()
    return 'cds' in s or 'credit default' in s or r['ticker'].upper().startswith(('CDS', 'C.'))

def _base(name):
    n = re.sub(r'(?i)\b(sovereign|credit default swaps?|cds|5y|10y|senior|usd|eur)\b', ' ', name)
    n = re.sub(r'\s+', ' ', n).strip(' ,.-').lower()
    return re.sub(r'^(the|republic of|kingdom of|state of)\s+', '', n).strip()

def _sovereign(r):
    return _base(r['name']) in COUNTRIES

def _flat(s): return re.sub(r'\s+', ' ', re.sub(r"[-.'&,]", '', s.lower()).replace('-', ' '))   # WAL-MART -> walmart
def _megacap(r):
    flat = _flat(f"{r['name']} {r['ticker'].replace('-', ' ')}")
    return next((t for t, (_, al) in MEGACAPS.items() if any(re.search(r'\b' + re.escape(a) + r'\b', flat) for a in al)), None)

def top_by_market_cap(n=TOP_N):
    """The n largest of the MEGACAPS candidates by market cap (Yahoo), cached for a day."""
    import events, yfinance as yf
    def rank():
        caps = {}
        for t in MEGACAPS:
            if t in ('SPACEX', 'CRWV'): continue
            try: caps[t] = float(yf.Ticker(t).fast_info['market_cap'] or 0)
            except Exception: pass
        if len(caps) < n: raise RuntimeError(f'market caps for only {len(caps)} names')
        return sorted(caps, key=lambda t: -caps[t])[:n]
    top, _ = events.cached('megacap_rank', 24, rank, [], retry_hours=6)
    return top or ['NVDA', 'MSFT', 'AAPL', 'GOOGL', 'AMZN', 'META', 'AVGO', 'TSLA', 'TSM', 'BRK-B']

def _catalogue_check(missing):
    """Once a month, search MacroFinance's instrument catalogue (/api/smarkets, 1 call) for CDS on names missing from the
    credit table, and log what it finds, so a name stored outside that table can be added by its ticker."""
    path = os.path.join(CACHE, 'cds_catalogue.json')
    try: old = json.load(open(path))
    except Exception: old = {}
    if not missing or time.time() - old.get('at', 0) < 30 * 86400 or calls_this_month() >= MONTHLY - 5: return
    try:
        rows = _rows(api('/api/smarkets', query='credit default swaps'))
        names = [f"{_pick(r, 'name', 'security', 'description', 'title') or ''} [{_pick(r, 'ticker', 'code', 'symbid', 'secid') or ''}]" for r in rows]
        hits = {t: [n for n in names if any(re.search(r'\b' + re.escape(a) + r'\b', _flat(n)) for a in MEGACAPS[t][1])] for t in missing}
        print(f'cds catalogue: {len(names)} results for "credit default swaps"; matches for missing names:', {t: h[:3] for t, h in hits.items() if h} or 'none')
        if rows: print('cds catalogue fields:', sorted(rows[0].keys())[:20])
        os.makedirs(CACHE, exist_ok=True); json.dump({'at': time.time(), 'hits': hits}, open(path, 'w'))
    except Exception as e:
        print('cds catalogue search failed:', str(e)[:160]); json.dump({'at': time.time()}, open(path, 'w'))

def _history(rows):
    """Daily history for the matched names, used for the trend sparkline: refreshed weekly per name and only while
    the monthly call budget has room for it (each name is one /api/security_history call)."""
    path = os.path.join(CACHE, 'cds_trends.json')
    try: store = json.load(open(path))
    except Exception: store = {}
    for r in rows:
        key = r.get('mf_ticker') or ''
        if not key: continue
        old = store.get(key) or {}
        if time.time() - old.get('at', 0) > 7 * 86400 and calls_this_month() < MONTHLY - 5:   # keep 5 for the daily table
            try:
                pts = []
                for h in _rows(api('/api/security_history', ticker=key, limit=90)):
                    v = _pick(h, 'close', 'last', 'value', 'price', 'px_last', num=True)
                    d = _pick(h, 'date', 'dt', 'time', 'as_of')
                    if v is not None and d: pts.append([str(d)[:10], v])
                store[key] = {'at': time.time(), 'pts': sorted(pts)[-90:]}
            except Exception as e:
                print(f'cds history {key}: {str(e)[:120]}'); store[key] = dict(old, at=time.time() - 6 * 86400)   # retry in a day
        if (store.get(key) or {}).get('pts'): r['trend'] = store[key]['pts']
    os.makedirs(CACHE, exist_ok=True); json.dump(store, open(path, 'w'))

def fetch_macrofinance():
    as_of = dt.datetime.now(dt.timezone.utc).isoformat()
    try: data = api('/api/securities_movers', asset_class='credit', limit=5000)
    except PlanError as e:     # remember it so build() waits a week before asking again
        os.makedirs(CACHE, exist_ok=True); json.dump({'at': time.time(), 'msg': str(e)}, open(_plan_path(), 'w')); raise
    rows = _rows(data)
    if rows:
        print('macrofinance credit fields:', sorted(rows[0].keys())[:30])
        smp = {k: (v if k != 'trend' else (str(v)[:120] + f' [{type(v).__name__}]')) for k, v in rows[0].items() if k != 'url'}
        print('macrofinance credit sample:', json.dumps(smp, default=str)[:600], f'({len(rows)} rows)')
    else: print('macrofinance credit answer shape:', type(data).__name__, str(data)[:300])
    return {'rows': rows, 'as_of': as_of}

def process(raw):
    rows, as_of = raw.get('rows') or [], raw.get('as_of')
    out = [_row(r, as_of) for r in rows]
    out = [r for r in out if r['value_bp'] is not None]
    cds = [r for r in out if _is_cds(r)] or out
    sov = [r for r in cds if _sovereign(r)]
    corp = [r for r in cds if r not in sov]
    found = {}
    for r in corp:
        t = _megacap(r)
        if t and t not in found: found[t] = dict(r, mf_ticker=r['ticker'], ticker=t)
    want = WATCH + [t for t in top_by_market_cap() if t not in WATCH]
    mega = [found.get(t) or {'name': MEGACAPS[t][0] + ' (no CDS quoted by MacroFinance)', 'ticker': t, 'tenor': '—', 'value_bp': None,
                             'chg_bp': None, 'chg_1w_bp': None, 'chg_1m_bp': None, 'trend': [], 'as_of': None} for t in want]
    _catalogue_check([t for t in want if t not in found])
    _history([r for r in mega if r.get('mf_ticker')])
    missing = [MEGACAPS[t][0] for t in want if t not in found]
    note = (f'Your names, then the {TOP_N} largest US-listed companies by market cap. MacroFinance credit table, refreshed daily; '
            f'trends from daily history, refreshed weekly ({calls_this_month()} of {MONTHLY} monthly calls used).')
    if missing: note += ' No CDS quoted for: ' + ', '.join(missing) + '.'
    print('cds matched mega-caps:', {t: (r['name'][:40], r['value_bp']) for t, r in found.items() if t in want}, '| missing:', missing)
    g10 = []
    for country, names in G10:
        r = next((r for r in sov if _base(r['name']) in names), None)
        g10.append(dict(r, name=country, mf_ticker=r['ticker']) if r else {'name': country + ' (no CDS quoted by MacroFinance)', 'ticker': '', 'tenor': '—',
                    'value_bp': None, 'chg_bp': None, 'chg_1w_bp': None, 'chg_1m_bp': None, 'trend': [], 'as_of': None})
    _history([r for r in g10 if r.get('mf_ticker')])   # after the mega-caps, so they get the budget first
    kw = re.compile(r'(?i)\b(united states|u\.?s\.?a?|america|united kingdom|britain|u\.?k\.?|germany|german|japan|canada|netherlands|switzerland|swiss|treasury|gilt|bund)\b')
    print('cds table names mentioning missing G10 countries:', [r['name'] for r in cds if kw.search(r['name'])][:40])
    print('cds G10:', {r['name']: r['value_bp'] for r in g10})
    return {'source': 'MacroFinance', 'sovereign': g10, 'corporate': mega, 'note': note,
            'credit_names': len(cds)}

def _plan_path(): return os.path.join(CACHE, 'cds_plan_error.json')

def build_macrofinance(errors):
    if not KEY:
        mark('cds', None, 'MACROFINANCE_API_KEY secret not set'); return None
    import events
    try: blocked = json.load(open(_plan_path()))
    except Exception: blocked = None
    if blocked and time.time() - blocked['at'] < 7 * 86400:        # plan lacks the data: ask again weekly
        mark('cds', False, blocked['msg'][:200], blocked['at']); return None
    n = len(errors)
    raw, saved = events.cached('cds_macrofinance_all', 24, fetch_macrofinance, errors, retry_hours=24)
    data = process(raw) if raw else None
    if not data:
        mark('cds', False, ('; '.join(errors[n:]) or 'no MacroFinance credit data yet')[:200]); return None
    print('cds credit names in table:', data.get('credit_names'))
    print('cds sovereign:', ', '.join(f"{r['name'][:28]} {r['value_bp']}" for r in data.get('sovereign', [])))
    print('cds corporate:', ', '.join(f"{r['name'][:28]} {r['value_bp']}" for r in data.get('corporate', [])))
    mark('cds', True, f"{len(data.get('sovereign', []))} sovereign, {len(data.get('corporate', []))} corporate; {calls_this_month()} of {MONTHLY} calls this month", saved)
    return data

def build_eulerpool(errors, mf):
    import eulerpool, events
    if not eulerpool.key():
        mark('eulerpool', None, 'EULERPOOL_API_KEY secret not set'); return None
    n = len(errors)
    raw, saved = events.cached('eulerpool_credit', 12, eulerpool.fetch, errors, retry_hours=6)
    if not raw:
        mark('eulerpool', False, ('; '.join(errors[n:]) or 'no reply')[:200]); return None
    for k in ('country_risk', 'credit_spreads', 'default_probabilities'):
        print(f'eulerpool {k}:', raw.get(k + '_error') or eulerpool.shape(raw.get(k)))
    g10 = {c for c, _ in eulerpool.G10} | {'UK'}            # public data: show what the G10 rows hold
    for r in raw.get('country_risk') or []:
        if isinstance(r, dict) and r.get('code2') in g10: print('eulerpool row:', {k: r.get(k) for k in ('code2', 'rating', 'default_spread', 'country_risk_premium', 'equity_risk_premium')})
    dpb = (raw.get('default_probabilities') or {}).get('buckets') if isinstance(raw.get('default_probabilities'), dict) else None
    if dpb: print('eulerpool bucket sample:', json.dumps(dpb[0])[:400])
    today = dt.datetime.utcnow().date().isoformat()
    out, parts, errs = {}, [], []
    for k, fn in (('sovereign', lambda: eulerpool.sovereign(raw['country_risk'], today, (mf or {}).get('sovereign'))),
                  ('spreads', lambda: eulerpool.spreads(raw['credit_spreads'])),
                  ('default_probabilities', lambda: eulerpool.default_probs(raw['default_probabilities']))):
        src = {'sovereign': 'country_risk', 'spreads': 'credit_spreads', 'default_probabilities': 'default_probabilities'}[k]
        if src not in raw: errs.append(f"{src}: {raw.get(src + '_error')}"); continue
        try: out[k] = fn()
        except Exception as e: errs.append(f'{src}: could not read the reply ({e})'); continue
    sov = [r for r in out.get('sovereign') or [] if r['value_bp'] is not None]
    pd_rows = (out.get('default_probabilities') or {}).get('rows') or []
    print('eulerpool sovereign:', ', '.join(f"{r['name']} {r['value_bp']}" for r in sov))
    print('eulerpool spreads:', ', '.join(f"{r['name'][:30]} {r['value_bp']}" for r in out.get('spreads') or []))
    print('eulerpool default probabilities:', ', '.join(f"{r['bucket']} {r['horizons']}" for r in pd_rows))
    det = f"{len(sov)} sovereign spreads, {len(out.get('spreads') or [])} credit spread series, {len(pd_rows)} default-probability buckets" + ('; ' + '; '.join(errs) if errs else '')
    mark('eulerpool', bool(sov or out.get('spreads') or pd_rows), det[:240], saved)
    out['saved'] = saved
    return out

def build(errors):
    mf = build_macrofinance(errors)
    try: ep = build_eulerpool(errors, mf)
    except Exception as e: ep = None; errors.append(f'eulerpool: {e}'); mark('eulerpool', False, str(e)[:200])
    if not mf and not ep: return None
    data = dict(mf or {'source': 'MacroFinance', 'sovereign': [], 'corporate': []})
    if ep:
        if ep.get('sovereign'):
            data['sovereign'] = ep['sovereign']
            data['sovereign_basis'] = ep['sovereign'][0].get('basis')
            data['sovereign_source'] = 'Eulerpool country risk (' + ('default spread' if data['sovereign_basis'] == 'default_spread' else 'country risk premium') + ')'
        data['spreads'] = ep.get('spreads') or []
        data['default_probabilities'] = ep.get('default_probabilities')
        data['eulerpool_saved'] = dt.datetime.utcfromtimestamp(ep['saved']).isoformat() + 'Z' if ep.get('saved') else None
    return data
