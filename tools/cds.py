"""Credit windows for market.json, from Eulerpool (tools/eulerpool.py; key in EULERPOOL_API_KEY):
  * sovereign: G10 country risk premiums / default spreads, ratings, equity risk premiums
  * corporate: credit spread indices and market-implied default probabilities
"""
import datetime as dt, json
from status import mark

def build_eulerpool(errors):
    import eulerpool, events
    if not eulerpool.key():
        mark('eulerpool', None, 'no key here: save one in SETTINGS → KEYS & LOGINS'); return None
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
    for k, fn in (('sovereign', lambda: eulerpool.sovereign(raw['country_risk'], today)),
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
    try: ep = build_eulerpool(errors)
    except Exception as e: errors.append(f'eulerpool: {e}'); mark('eulerpool', False, str(e)[:200]); return None
    if not ep: return None
    basis = (ep.get('sovereign') or [{}])[0].get('basis')
    return {'source': 'Eulerpool', 'sovereign': ep.get('sovereign') or [], 'sovereign_basis': basis,
            'sovereign_source': 'Eulerpool country risk (' + ('default spread' if basis == 'default_spread' else 'country risk premium') + ')',
            'spreads': ep.get('spreads') or [], 'default_probabilities': ep.get('default_probabilities'),
            'eulerpool_saved': dt.datetime.utcfromtimestamp(ep['saved']).isoformat() + 'Z' if ep.get('saved') else None}
