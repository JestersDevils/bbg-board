"""Eulerpool (eulerpool.com) credit data for the CDS windows. Key: GitHub secret EULERPOOL_API_KEY, sent only to
api.eulerpool.com (as the `token` query parameter) and never written to the site or the log.

  * /api/1/macro/country-risk            -> sovereign default spreads, ratings, country risk premiums (updated weekly)
  * /api/1/macro/credit-spreads          -> corporate credit spread indices (ICE BofA OAS, Moody's Baa/Aaa; FRED data)
  * /api/1/fixed-income/default-probabilities -> market-implied default probabilities by credit bucket

The build keeps its own history of each series in .cache so the windows can show 1W / 1M changes and a trend line.
"""
import datetime as dt, json, os, re, urllib.error, urllib.parse, urllib.request

BASE = 'https://api.eulerpool.com'
CACHE = os.environ.get('MM_CACHE_DIR', '.cache')

def key():
    return (os.environ.get('EULERPOOL_API_KEY') or '').strip()

def _mask(s):
    return str(s).replace(key() or '\0', '***')

def get(path, **params):
    url = f'{BASE}{path}?' + urllib.parse.urlencode(dict({k: v for k, v in params.items() if v is not None}, token=key()))
    req = urllib.request.Request(url, headers={'accept': 'application/json', 'User-Agent': 'bbg-board-build'})
    try:
        with urllib.request.urlopen(req, timeout=30) as r: return json.load(r)
    except urllib.error.HTTPError as e:
        body = e.read()[:200].decode('utf-8', 'replace')
        try: body = json.loads(body).get('error') or body
        except Exception: pass
        raise RuntimeError(_mask(f'HTTP {e.code}: {body}'.strip())) from None
    except urllib.error.URLError as e:
        raise RuntimeError(_mask(f'connection failed: {e.reason}')) from None

def shape(j, depth=0):
    """Short description of a JSON reply (keys and types only, no values) for the build log."""
    if depth > 2: return '…'
    if isinstance(j, dict): return '{' + ', '.join(f'{k}: {shape(v, depth + 1)}' for k, v in list(j.items())[:12]) + '}'
    if isinstance(j, list): return f'[{len(j)} x {shape(j[0], depth + 1)}]' if j else '[]'
    return type(j).__name__

def _f(v):
    try:
        v = float(v)
        return None if v != v else v
    except (TypeError, ValueError): return None

# ---- history kept in the build cache (for 1W / 1M changes and trend lines) ----------------
def _hist_path(name): return os.path.join(CACHE, f'eulerpool_hist_{name}.json')

def remember(name, date, values):
    """Store {series: value} under date; returns the whole history {date: {series: value}} (last 400 days)."""
    os.makedirs(CACHE, exist_ok=True)
    try: h = json.load(open(_hist_path(name)))
    except Exception: h = {}
    if date and values: h[date] = values
    keep = sorted(h)[-400:]
    h = {d: h[d] for d in keep}
    json.dump(h, open(_hist_path(name), 'w'))
    return h

def _ago(hist, series, date, days):
    """Value of `series` on the latest stored date at least `days` before `date`."""
    d0 = dt.date.fromisoformat(date[:10])
    cut, oldest = (d0 - dt.timedelta(days=days)).isoformat(), (d0 - dt.timedelta(days=days * 2 + 3)).isoformat()   # 1W: 6-15 days back
    for d in sorted(hist, reverse=True):
        if oldest <= d <= cut and hist[d].get(series) is not None: return hist[d][series]
    return None

def _trend(hist, series, n=26):
    pts = [(d, hist[d][series]) for d in sorted(hist) if hist[d].get(series) is not None][-n:]
    return [[d, round(v, 2)] for d, v in pts] if len(pts) > 1 else None

# ---- sovereign: country risk ------------------------------------------------------------------
G10 = [('US', 'United States'), ('GB', 'United Kingdom'), ('DE', 'Germany'), ('FR', 'France'), ('IT', 'Italy'), ('JP', 'Japan'),
       ('CA', 'Canada'), ('BE', 'Belgium'), ('NL', 'Netherlands'), ('SE', 'Sweden'), ('CH', 'Switzerland')]

def _to_bp(values):
    """Default spreads may come as fractions (0.0071), percent (0.71) or bp (71): pick the scale from the largest value."""
    vals = [abs(v) for v in values if v is not None]
    top = max(vals) if vals else 0
    return 10000 if top < 1 else 100 if top < 100 else 1

def sovereign(rows, today, mf_rows=None):
    if isinstance(rows, dict): rows = rows.get('data') or rows.get('results') or rows.get('countries') or []
    by = {}
    for r in rows or []:
        if isinstance(r, dict):
            for k in (r.get('code2'), r.get('code3'), (r.get('country') or '').lower()):
                if k: by[str(k).upper() if len(str(k)) <= 3 else k] = r
    k_ds = _to_bp([_f(r.get('default_spread')) for r in rows or [] if isinstance(r, dict)])
    k_crp = _to_bp([_f(r.get('country_risk_premium')) for r in rows or [] if isinstance(r, dict)])
    k_erp = 1 if max([abs(_f(r.get('equity_risk_premium')) or 0) for r in rows or [] if isinstance(r, dict)] or [0]) >= 1 else 100
    date = (next((r.get('date') or r.get('updated_at') or r.get('as_of') for r in rows or [] if isinstance(r, dict) and (r.get('date') or r.get('updated_at') or r.get('as_of'))), None) or today)[:10]
    # Eulerpool leaves default_spread empty; then the headline is the country risk premium (Damodaran's sovereign spread,
    # scaled for equity risk), which it does fill.
    has_ds = any(_f(r.get('default_spread')) is not None for r in rows or [] if isinstance(r, dict))
    field, kk = ('default_spread', k_ds) if has_ds else ('country_risk_premium', k_crp)
    vals = {}
    for c2, name in G10:
        r = by.get(c2) or by.get(name.lower()) or (by.get('UK') if c2 == 'GB' else None)
        if r and _f(r.get(field)) is not None: vals[c2] = round(_f(r[field]) * kk, 1)
    hist = remember('sovereign' if has_ds else 'sovereign_crp', date, vals)
    mf = {r.get('name'): r for r in mf_rows or []}
    out = []
    for c2, name in G10:
        r = by.get(c2) or by.get(name.lower()) or (by.get('UK') if c2 == 'GB' else None)
        v = vals.get(c2)
        m = mf.get(name) or {}
        w, mo = _ago(hist, c2, date, 6), _ago(hist, c2, date, 28)
        out.append({'name': name, 'code': c2, 'rating': (r or {}).get('rating'), 'value_bp': v,
                    'chg_1w_bp': None if v is None or w is None else round(v - w, 1), 'chg_1m_bp': None if v is None or mo is None else round(v - mo, 1),
                    'crp_bp': None if not r or _f(r.get('country_risk_premium')) is None else round(_f(r['country_risk_premium']) * k_crp, 1),
                    'erp_pct': None if not r or _f(r.get('equity_risk_premium')) is None else round(_f(r['equity_risk_premium']) * k_erp, 2),
                    'cds_bp': m.get('value_bp'), 'cds_chg_bp': m.get('chg_bp'),
                    'trend': _trend(hist, c2) or m.get('trend'), 'as_of': date, 'missing': None if r else 'not in Eulerpool country list', 'basis': field})
    return out

# ---- corporate: credit spread indices ---------------------------------------------------------
def _records(j, path=''):
    """Yield (label, record) for every dict in the reply that carries a value (walks nested lists/dicts)."""
    if isinstance(j, list):
        for x in j: yield from _records(x, path)
    elif isinstance(j, dict):
        if any(k in j for k in ('value', 'spread', 'oas', 'latest')) and not any(isinstance(v, (list, dict)) for k, v in j.items() if k in ('value', 'spread')):
            yield path, j
        for k, v in j.items():
            if isinstance(v, (list, dict)): yield from _records(v, k if not path else path)

def spreads(j):
    """Series -> latest bp level with 1D / 1W / 1M changes and a trend, from the credit-spreads reply."""
    series = {}
    if isinstance(j, dict) and isinstance(j.get('data'), list) and j['data'] and isinstance(j['data'][0], dict) and isinstance(j['data'][0].get('data'), list): j = j['data']
    if isinstance(j, list) and j and all(isinstance(x, dict) and isinstance(x.get('data'), list) for x in j):
        for x in j:                                      # the real format: [{seriesId, name, category, data: [{date, value}]}]
            sid = x.get('seriesId') or x.get('series_id') or x.get('id') or x.get('name')
            s = series.setdefault(sid, {'id': sid, 'title': x.get('name') or x.get('title') or sid, 'category': x.get('category') or '', 'pts': {}})
            for p in x['data']:
                if isinstance(p, dict):
                    pv, pd_ = _f(p.get('value')), str(p.get('date') or '')[:10]
                    if pv is not None and pd_: s['pts'][pd_] = pv
        j = []
    for label, r in _records(j):
        sid = r.get('series_id') or r.get('id') or r.get('symbol') or r.get('name') or r.get('title') or label
        v = _f(r.get('value', r.get('spread', r.get('oas', r.get('latest')))))
        d = str(r.get('date') or r.get('as_of') or '')[:10]
        if v is None or not sid: continue
        s = series.setdefault(sid, {'id': sid, 'title': r.get('title') or r.get('name') or sid, 'category': r.get('category') or label, 'pts': {}})
        if isinstance(r.get('history') or r.get('data'), list):
            for p in r.get('history') or r.get('data'):
                pv, pd_ = _f(p.get('value')), str(p.get('date') or '')[:10]
                if pv is not None and pd_: s['pts'][pd_] = pv
        if d: s['pts'][d] = v
        else: s['pts'].setdefault('latest', v)
    out = []
    for s in series.values():
        cat = str(s['category'] or '').lower()
        if re.search(r'yield_curve|money_market|ted', cat + ' ' + str(s['id']).lower() + ' ' + str(s['title']).lower()): continue   # not corporate credit
        pts = sorted((d, v) for d, v in s['pts'].items() if d != 'latest')
        if not pts and 'latest' in s['pts']: pts = [('', s['pts']['latest'])]
        if not pts: continue
        d0, v0 = pts[-1]
        k = 100 if abs(v0) < 30 else 1                   # FRED OAS is in percent: show bp
        ago = lambda days: next((v for d, v in reversed(pts) if d and d0 and (dt.date.fromisoformat(d0) - dt.timedelta(days=days * 2 + 3)).isoformat() <= d <= (dt.date.fromisoformat(d0) - dt.timedelta(days=days)).isoformat()), None)
        prev = pts[-2][1] if len(pts) > 1 else None
        w, mo = ago(6), ago(28)
        out.append({'id': s['id'], 'name': s['title'], 'category': s['category'], 'value_bp': round(v0 * k, 1), 'as_of': d0 or None,
                    'chg_bp': None if prev is None else round((v0 - prev) * k, 1), 'chg_1w_bp': None if w is None else round((v0 - w) * k, 1),
                    'chg_1m_bp': None if mo is None else round((v0 - mo) * k, 1),
                    'trend': [[d, round(v * k, 1)] for d, v in pts[-60:]] if len(pts) > 1 else None})
    order = ['investment', 'aaa', 'aa', ' a ', 'bbb', 'baa', 'high', 'bb', ' b ', 'ccc']
    out.sort(key=lambda r: next((i for i, o in enumerate(order) if o.strip() in (' ' + str(r['name']).lower() + ' ' + str(r['category']).lower() + ' ')), 99))
    return out

# ---- corporate: implied default probabilities -------------------------------------------------
def _horizons(v):
    """{'1Y': p, '5Y': p, ...} from a dict ({"1y": p} / {"1": p}), a list ([{years|horizon|t, probability|value}]) or a number."""
    out = {}
    if isinstance(v, dict):
        for k, x in v.items():
            m = re.search(r'(\d+)', str(k))
            if m and _f(x) is not None: out[m.group(1) + 'Y'] = _f(x)
    elif isinstance(v, list):
        for x in v:
            if not isinstance(x, dict): continue
            yrs = next((x[k] for k in ('years', 'horizon', 'horizonYears', 't', 'year', 'tenor') if k in x), None)
            p = next((_f(x[k]) for k in ('probability', 'cumulativeDefaultProbability', 'pd', 'value') if k in x and _f(x[k]) is not None), None)
            m = re.search(r'(\d+)', str(yrs)) if yrs is not None else None
            if m and p is not None: out[m.group(1) + 'Y'] = p
    elif _f(v) is not None: out['5Y'] = _f(v)          # a single number: the API's default horizon
    return out

def default_probs(j):
    """Rows {bucket, spread_bp, horizons {label: %}} from the default-probabilities reply, whatever its nesting."""
    if isinstance(j, dict) and isinstance(j.get('buckets'), list):      # the real format
        meta = {k: v for k, v in j.items() if k != 'buckets'}
        out = []
        for x in j['buckets']:
            if not isinstance(x, dict): continue
            hz = _horizons(x.get('cumulativeDefaultProbability'))
            if not hz and _f(x.get('annualHazardRate')) is not None: hz = {'1Y': 1 - __import__('math').exp(-_f(x['annualHazardRate']))}
            scale = 100 if hz and max(abs(v) for v in hz.values()) <= 1 else 1
            b = str(x.get('bucket') or x.get('seriesName') or '').replace('_', ' ').strip()
            b = b.upper() if len(b) <= 4 else b[:1].upper() + b[1:]
            hr = _f(x.get('annualHazardRate'))
            out.append({'bucket': b, 'series': x.get('seriesName') or x.get('seriesId'), 'spread_bp': _f(x.get('oasBps')),
                        'hazard_pct': None if hr is None else round(hr * (100 if abs(hr) <= 1 else 1), 2),
                        'as_of': str(x.get('asOf') or '')[:10] or None,
                        'horizons': {h: round(v * scale, 2) for h, v in sorted(hz.items(), key=lambda kv: int(kv[0][:-1]))}})
        rec = _f(meta.get('recoveryRate'))
        return {'rows': out, 'recovery': rec if rec is not None else 0.4, 'model': meta.get('model')}
    if isinstance(j, dict) and isinstance(j.get('data'), (list, dict)): meta, j = {k: v for k, v in j.items() if k != 'data'}, j['data']
    else: meta = {}
    items = j.items() if isinstance(j, dict) else ((x.get('bucket') or x.get('name') or x.get('rating') or x.get('category') or str(i), x) for i, x in enumerate(j or []))
    out = []
    for name, x in items:
        if not isinstance(x, dict): continue
        flat = {}
        for k, v in x.items():
            if isinstance(v, dict):
                for k2, v2 in v.items(): flat[f'{k2}' if re.search(r'\d', str(k2)) else f'{k}_{k2}'] = v2
            else: flat[k] = v
        spread = next((_f(flat[k]) for k in flat if re.search(r'spread|oas', k, re.I) and _f(flat[k]) is not None), None)
        hz = {}
        for k, v in flat.items():
            m = re.search(r'(\d+)\s*(y|yr|year)', str(k), re.I)
            if m and _f(v) is not None and not re.search(r'spread|oas', k, re.I): hz[m.group(1) + 'Y'] = _f(v)
        if not hz and spread is None: continue
        scale = 100 if hz and max(abs(v) for v in hz.values()) <= 1 else 1     # probabilities as fractions -> percent
        b = str(flat.get('label') or flat.get('name') or name).replace('_', ' ').strip()
        b = b.upper() if len(b) <= 4 else b[:1].upper() + b[1:]
        out.append({'bucket': b, 'series': flat.get('series_id') or flat.get('series'),
                    'spread_bp': None if spread is None else round(spread * (100 if abs(spread) < 30 else 1), 1),
                    'as_of': str(flat.get('date') or meta.get('date') or '')[:10] or None,
                    'horizons': {h: round(v * scale, 2) for h, v in sorted(hz.items(), key=lambda kv: int(kv[0][:-1]))}})
    return {'rows': out, 'recovery': meta.get('recovery') or (j.get('recovery') if isinstance(j, dict) else None) or 0.4}

# ---- one build: 3 calls --------------------------------------------------------------------
def fetch():
    """Raw replies (cached by the caller)."""
    out = {}
    for name, path, params in (('country_risk', '/api/1/macro/country-risk', {'rated': 'true'}),
                               ('credit_spreads', '/api/1/macro/credit-spreads', {'days': 90}),
                               ('default_probabilities', '/api/1/fixed-income/default-probabilities', {})):
        try: out[name] = get(path, **params)
        except Exception as e: out[name + '_error'] = str(e)[:200]
    if not any(k for k in out if not k.endswith('_error')): raise RuntimeError('; '.join(out.values())[:300])
    return out
