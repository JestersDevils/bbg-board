"""Narwhal (narwhalapi.com): central bank rate odds, government yields abroad, inflation expectations,
Treasury auctions and CFTC futures positioning for market.json.

The free plan gives $10 of credit a month, and most calls cost $0.002. The credit is kept by these rules:
  * Only the GitHub build calls Narwhal. The LAN server and local builds copy the result from the published site, which
    costs nothing, so there is one spender and one running total.
  * Each item has its own refresh time (JOBS below), kept in .cache/narwhal.json between builds.
  * A running total for the month stops at MONTH_CAP. It uses the cost Narwhal reports for each call, or the list price
    when a call gets no answer.
  * Narwhal also reports the balance left. No call is made that would take it below RESERVE, so anything else using
    the same key, or a lost cache, is covered too.
  * One build makes at most RUN_CALLS calls. Nothing is retried within a build.
Free credit renews on the first day of each month (UTC). With no card on the account Narwhal answers 402 at zero.
"""
import datetime as dt, json, os, time, urllib.error, urllib.parse, urllib.request
from status import mark

BASE = 'https://api.narwhalapi.com'
SITE = 'https://jestersdevils.github.io/bbg-board/data/market.json'
UA = 'Mozilla/5.0 (markets-monitor)'
CREDIT, MONTH_CAP, RESERVE, PRICE = 10.0, 9.0, 0.50, 0.002      # US dollars
RUN_CALLS, GAP = 60, 1.3                                         # free plan: 50 calls a minute
RETRY_H = 6

BANKS = [('federal-reserve', 'Federal Reserve'), ('european-central-bank', 'European Central Bank'), ('bank-of-england', 'Bank of England'),
         ('bank-of-japan', 'Bank of Japan'), ('bank-of-canada', 'Bank of Canada'), ('reserve-bank-of-australia', 'Reserve Bank of Australia')]
CURVES = [('USA', 'United States'), ('DEU', 'Germany'), ('GBR', 'United Kingdom'), ('JPN', 'Japan'), ('AUS', 'Australia'),
          ('SWE', 'Sweden'), ('NOR', 'Norway')]                    # Canada and Switzerland run about a month behind there
TENORS = ('2y', '5y', '10y', '30y')
INFLATION = [('breakeven_5y', '5Y breakeven', 10), ('breakeven_10y', '10Y breakeven', 10), ('forward_5y5y', '5Y5Y forward', 10),
             ('survey_1y', 'NY Fed survey, 1Y ahead', 72), ('survey_3y', 'NY Fed survey, 3Y ahead', 72)]
MARKETS = [('13874A', 'E-mini S&P 500'), ('209742', 'E-mini Nasdaq 100'), ('239742', 'E-mini Russell 2000'), ('1170E1', 'VIX futures'),
           ('042601', '2Y T-Note'), ('043602', '10Y T-Note'), ('099741', 'Euro'), ('097741', 'Japanese yen'),
           ('067651', 'WTI crude'), ('023651', 'Natural gas'), ('088691', 'Gold'), ('085692', 'Copper')]

class Stop(RuntimeError):
    """No more calls in this build (credit limit, rate limit or refused key)."""

def f(x, nd=4):
    try: return round(float(x), nd)
    except (TypeError, ValueError): return None

# ---------------- client with the spending limit ----------------
class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *a, **k): return None              # a redirect would carry the key to another host
_open = urllib.request.build_opener(NoRedirect).open

class Client:
    def __init__(self, key, ledger, now, save=lambda: None):
        self.key, self.save, self.n, self.last = key, save, 0, 0.0
        month = now.strftime('%Y-%m')
        if ledger.get('month') != month:                           # new month, new credit: the old balance no longer applies
            ledger.clear(); ledger.update(month=month, spent=0.0, calls=0, balance=None)
        self.ledger = ledger

    def check(self):
        led = self.ledger
        if self.n >= RUN_CALLS: raise Stop(f'{RUN_CALLS} calls made in this build')
        if led['spent'] + PRICE > MONTH_CAP: raise Stop(f'monthly limit of ${MONTH_CAP:.2f} reached')
        if led['balance'] is not None and led['balance'] - PRICE < RESERVE: raise Stop(f"only ${led['balance']:.2f} of credit left")

    def charge(self, headers, assume):
        """assume: cost to book when the reply doesn't state one."""
        cost, bal = f(headers.get('X-Narwhal-Cost'), 6), f(headers.get('X-Narwhal-Balance'), 6)
        cost = assume if cost is None or cost < 0 else cost
        self.ledger['spent'] = round(self.ledger['spent'] + cost, 6)
        if cost: self.ledger['calls'] += 1
        if bal is not None: self.ledger['balance'] = bal
        self.save()

    def get(self, path, **params):
        self.check()
        wait = GAP - (time.time() - self.last)
        if self.n and wait > 0: time.sleep(wait)
        self.n += 1; self.last = time.time()
        q = urllib.parse.urlencode({k: v for k, v in params.items() if v is not None})
        req = urllib.request.Request(BASE + path + ('?' + q if q else ''),
                                     headers={'Authorization': 'Bearer ' + self.key, 'Accept': 'application/json', 'User-Agent': UA})
        try:
            with _open(req, timeout=25) as r:
                self.charge(r.headers, PRICE)
                return json.loads(r.read().decode('utf-8'))
        except urllib.error.HTTPError as e:
            self.charge(e.headers, 0.0)                            # Narwhal doesn't charge for errors
            if e.code == 402: self.ledger['balance'] = 0.0; self.save(); raise Stop('no credit left this month')
            if e.code in (401, 403): raise Stop(f'key refused (HTTP {e.code})')
            if e.code == 429: raise Stop('rate limited')
            raise RuntimeError(f'HTTP {e.code}')
        except (urllib.error.URLError, TimeoutError, ConnectionError) as e:
            self.charge({}, PRICE)                                 # no answer: it may still have been charged
            raise RuntimeError(f'no answer ({type(e).__name__})')

# ---------------- replies -> what the page shows ----------------
def policy(j):
    rows = [{'date': str(m.get('resolves_at') or '')[:10], 'p_cut': f(m.get('p_cut')), 'p_hold': f(m.get('p_hold')), 'p_hike': f(m.get('p_hike')),
             'exp_bp': f(m.get('expected_change_bps'), 1), 'cum_bp': f(m.get('cumulative_change_bps'), 1)} for m in j.get('meetings') or []]
    rows = sorted((r for r in rows if r['date'] and r['p_hold'] is not None), key=lambda r: r['date'])
    return {'as_of': j.get('as_of'), 'meetings': rows[:6]}

def back(points, days):
    """Latest value at least `days` before the newest one. points: [(date, value)], oldest first."""
    cut = (dt.date.fromisoformat(points[-1][0]) - dt.timedelta(days=days)).isoformat()
    return next((v for d, v in reversed(points) if d <= cut), None)

def curve(j):
    obs = sorted(j.get('observations') or [], key=lambda o: o['date'])
    out = {'date': obs[-1]['date'], 'yields': {}} if obs else None
    for t in TENORS if obs else ():
        pts = [(o['date'], f(y.get('yield_percent'), 3)) for o in obs for y in o.get('yields') or [] if str(y.get('maturity')).lower() == t]
        pts = [p for p in pts if p[1] is not None]
        if not pts: continue
        last, wk = pts[-1][1], back(pts, 7)
        out['yields'][t] = {'y': last, 'd1': round((last - pts[-2][1]) * 100, 1) if len(pts) > 1 else None,
                            'w1': round((last - wk) * 100, 1) if wk is not None else None}
    if not out or not out['yields']: raise RuntimeError('no yields in the reply')
    return out

def inflation(j):
    v = f(j.get('value_percent'), 3)
    if v is None: raise RuntimeError('no value in the reply')
    return {'value': v, 'period': j.get('period')}

def auctions(j):
    rows = []
    for a in j.get('auctions') or []:
        acc = f(a.get('total_accepted'), 0)
        share = lambda k: round(f(a.get(k), 0) / acc * 100, 1) if acc and f(a.get(k), 0) is not None else None
        rate = next(((f(a.get(k), 3), lab) for k, lab in (('high_yield', 'yield'), ('investment_rate', 'yield'), ('high_discount_margin', 'margin'),
                                                       ('high_discount_rate', 'discount')) if f(a.get(k), 3) is not None), (None, None))
        amt = f(a.get('offering_amount'), 0)
        rows.append({'date': a.get('auction_date'), 'time': a.get('closing_time_eastern'), 'type': a.get('type'), 'term': a.get('term'), 'reopening': bool(a.get('reopening')),
                     'size_bn': round(amt / 1e9, 1) if amt else None, 'btc': f(a.get('bid_to_cover'), 2), 'rate': rate[0], 'rate_kind': rate[1],
                     'indirect': share('indirect_accepted'), 'direct': share('direct_accepted'), 'dealer': share('primary_dealer_accepted')})
    return [r for r in rows if r['date']]

def positions(j):
    rep = {r.get('report'): r for r in j.get('reports') or []}
    leg = rep.get('legacy')
    if not leg: raise RuntimeError('no legacy report in the reply')
    spec = next((t for t in leg.get('traders') or [] if t.get('category') == 'non_commercial'), None)
    if not spec: raise RuntimeError('no speculator row in the reply')
    n = lambda k: f(spec.get(k), 0)
    oi, net = f(leg.get('open_interest'), 0), n('net')
    return {'date': leg.get('report_date') or j.get('report_date'), 'long': n('long'), 'short': n('short'), 'net': net, 'chg': n('net_change'), 'oi': oi,
            'pct_oi': round(net / oi * 100, 1) if oi and net is not None else None}

def positions_due(item, now):
    """Positions are usually Tuesday's and come out on Friday, so the next report is due 10 days after the date of the last one."""
    d = ((item or {}).get('data') or {}).get('date')
    return not d or now >= dt.datetime.fromisoformat(d).replace(tzinfo=dt.timezone.utc) + dt.timedelta(days=10, hours=21)

def jobs(now):
    """(id, hours between refreshes, path, params, parser), most useful first in case the limit is reached."""
    ago = lambda d: (now - dt.timedelta(days=d)).date().isoformat()
    out = [('policy:' + a, 3, f'/v1/predictions/policy-paths/{a}', {}, policy) for a, _ in BANKS]
    out += [('auctions:upcoming', 10, '/v1/economics/USA/treasury/auctions/upcoming', {}, auctions),
            ('auctions:results', 10, '/v1/economics/USA/treasury/auctions', {'limit': 40}, auctions)]
    out += [('curve:' + c, 10, f'/v1/economics/{c}/yield-curve/history', {'start': ago(21), 'end': ago(0), 'limit': 30}, curve) for c, _ in CURVES]
    out += [('inflation:' + k, h, '/v1/economics/USA/inflation-expectations', {'measure': k}, inflation) for k, _, h in INFLATION]
    out += [('cot:' + c, 12, f'/v1/markets/positions/{c}', {}, positions) for c, _ in MARKETS]
    return out

# ---------------- refresh and assemble ----------------
def refresh(client, items, now):
    errs, t = [], now.timestamp()
    for jid, hours, path, params, parse in jobs(now):
        it = items.get(jid) or {}
        if it.get('at') and t - it['at'] < hours * 3600 - 600: continue
        if it.get('failed') and t - it['failed'] < RETRY_H * 3600: errs.append(f"{jid}: {it.get('error')}"); continue
        if jid.startswith('cot:') and not positions_due(it, now): continue
        try:
            items[jid] = {'at': t, 'data': parse(client.get(path, **params))}
        except Stop as e:
            errs.append(str(e)); break
        except Exception as e:                                     # keep the last good copy, wait before trying again
            items[jid] = dict(it, failed=t, error=str(e)[:100]); errs.append(f'{jid}: {str(e)[:100]}')
    return errs

def assemble(items, ledger, now):
    data = lambda jid: (items.get(jid) or {}).get('data')
    today = now.astimezone(__import__('zoneinfo').ZoneInfo('America/New_York')).date().isoformat()
    banks = []
    for a, name in BANKS:
        d = data('policy:' + a)
        mt = [m for m in (d or {}).get('meetings') or [] if m['date'] >= today]
        if mt: banks.append({'id': a, 'name': name, 'as_of': d['as_of'], 'meetings': mt})
    yl = [{'id': c, 'name': name, **data('curve:' + c)} for c, name in CURVES if data('curve:' + c)]
    us = next((r['yields'].get('10y') for r in yl if r['id'] == 'USA'), None)
    for r in yl:
        t = r['yields'].get('10y')
        r['vs_us'] = round((t['y'] - us['y']) * 100) if t and us and r['id'] != 'USA' else None
    up = [a for a in data('auctions:upcoming') or [] if a['date'] >= today]
    res = sorted((a for a in data('auctions:results') or [] if a['btc'] is not None), key=lambda a: a['date'], reverse=True)
    is_bill = lambda a: a['type'] in ('bill', 'cmb')               # several bills a week would push the notes and bonds out
    res = [a for a in res if not is_bill(a)][:8] + [a for a in res if is_bill(a)][:5]
    out = {'policy': banks, 'yields': yl, 'inflation': [{'id': k, 'name': n, **data('inflation:' + k)} for k, n, _ in INFLATION if data('inflation:' + k)],
           'auctions': {'upcoming': sorted(up, key=lambda a: a['date']), 'results': sorted(res, key=lambda a: a['date'], reverse=True)},
           'positions': [{'id': c, 'name': n, **data('cot:' + c)} for c, n in MARKETS if data('cot:' + c)],
           'budget': {'month': ledger['month'], 'spent': round(ledger['spent'], 3), 'calls': ledger['calls'], 'balance': ledger['balance'], 'cap': MONTH_CAP, 'credit': CREDIT}}
    ats = [i['at'] for i in items.values() if i.get('at')]
    out['saved'] = dt.datetime.fromtimestamp(max(ats), dt.timezone.utc).isoformat() if ats else None
    return out if ats else None

def budget_text(b): return f"${b['spent']:.2f} of ${b['credit']:.0f} used in {b['month']} ({b['calls']} calls)"

def published():
    with urllib.request.urlopen(urllib.request.Request(SITE, headers={'User-Agent': UA}), timeout=25) as r:
        return json.loads(r.read().decode('utf-8')).get('narwhal')

def build(now, errors):
    """The narwhal block for market.json, or None. Never raises."""
    try:
        if os.environ.get('GITHUB_ACTIONS') != 'true':             # the single spender is the GitHub build
            import events
            d, at = events.cached('narwhal_site', 1, published, errors, retry_hours=1)
            mark('narwhal', bool(d) or None, ('from the website build · ' + budget_text(d['budget'])) if d else 'waiting for the website build', at)
            return d
        key = os.environ.get('NARWHAL_API_KEY', '').strip()
        cache = os.environ.get('MM_CACHE_DIR', '.cache'); os.makedirs(cache, exist_ok=True)
        path, st = os.path.join(cache, 'narwhal.json'), {}
        try:
            with open(path) as fh: st = json.load(fh)
        except (OSError, ValueError): pass
        items, ledger = st.setdefault('items', {}), st.setdefault('ledger', {})
        def save():
            with open(path + '.tmp', 'w') as fh: json.dump(st, fh)
            os.replace(path + '.tmp', path)
        client = Client(key, ledger, now, save)
        if not key: mark('narwhal', None, 'NARWHAL_API_KEY secret not set'); return assemble(items, ledger, now)
        errs = refresh(client, items, now); save()
        out = assemble(items, ledger, now)
        txt = budget_text(dict(ledger, credit=CREDIT))
        print(f'narwhal: {client.n} calls in this build, {txt}, balance {ledger["balance"]}')
        errors.extend(f'narwhal {e}' for e in errs)
        mark('narwhal', not errs, txt + (' · ' + '; '.join(errs) if errs else ''), None if client.n else max([i.get('at') or 0 for i in items.values()] or [0]) or None)
        return out
    except Exception as e:
        errors.append(f'narwhal: {type(e).__name__}: {str(e)[:120]}'); mark('narwhal', False, str(e)[:160]); return None
