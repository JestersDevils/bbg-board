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
MEGACAPS = {'AAPL': 'Apple', 'MSFT': 'Microsoft', 'NVDA': 'Nvidia', 'AMZN': 'Amazon', 'GOOGL': 'Alphabet', 'META': 'Meta',
            'AVGO': 'Broadcom', 'TSLA': 'Tesla', 'JPM': 'JPMorgan', 'BRK.B': 'Berkshire', 'ORCL': 'Oracle', 'WMT': 'Walmart'}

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

def _megacap(r):
    s = f"{r['name']} {r['ticker']}"
    flat = re.sub(r"[-.'&]", '', s.lower())      # WAL-MART -> walmart, keeps word boundaries
    return next((t for t, n in MEGACAPS.items() if re.search(r'\b' + re.escape(n.lower()) + r'\b', flat) or re.search(r'\b' + re.escape(t) + r'\b', s)), None)

def fetch_macrofinance():
    as_of = dt.datetime.now(dt.timezone.utc).isoformat()
    try: data = api('/api/securities_movers', asset_class='credit', limit=200)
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
    mega = [dict(r, ticker=_megacap(r)) for r in corp if _megacap(r)]
    note = f'MacroFinance credit table, refreshed daily ({calls_this_month()} of {MONTHLY} monthly calls used).'
    if len(mega) < 10: note += f" MacroFinance's credit table has {len(mega)} mega-cap name(s); the widest other corporate spreads fill the rest."
    return {'source': 'MacroFinance', 'sovereign': sorted(sov, key=lambda r: -(r['value_bp'] or 0))[:16],
            'corporate': (mega + sorted([r for r in corp if not _megacap(r)], key=lambda r: -(r['value_bp'] or 0))[:max(0, 10 - len(mega))])[:16], 'note': note}

def _plan_path(): return os.path.join(CACHE, 'cds_plan_error.json')

def build(errors):
    if not KEY:
        mark('cds', None, 'MACROFINANCE_API_KEY secret not set'); return None
    import events
    try: blocked = json.load(open(_plan_path()))
    except Exception: blocked = None
    if blocked and time.time() - blocked['at'] < 7 * 86400:        # plan lacks the data: ask again weekly
        mark('cds', False, blocked['msg'][:200], blocked['at']); return None
    n = len(errors)
    raw, saved = events.cached('cds_macrofinance_raw', 24, fetch_macrofinance, errors, retry_hours=24)
    data = process(raw) if raw else None
    if not data:
        mark('cds', False, ('; '.join(errors[n:]) or 'no MacroFinance credit data yet')[:200]); return None
    print('cds sovereign:', ', '.join(f"{r['name'][:28]} {r['value_bp']}" for r in data.get('sovereign', [])))
    print('cds corporate:', ', '.join(f"{r['name'][:28]} {r['value_bp']}" for r in data.get('corporate', [])))
    mark('cds', True, f"{len(data.get('sovereign', []))} sovereign, {len(data.get('corporate', []))} corporate; {calls_this_month()} of {MONTHLY} calls this month", saved)
    return data
