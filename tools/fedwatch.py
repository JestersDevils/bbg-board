"""FOMC rate probabilities from 30-day fed funds futures (CME FedWatch-style method).

Inputs: fed funds futures (Yahoo Finance, ZQ<month><yy>.CBT) -> implied monthly average rate = 100 - price;
        effective fed funds rate + target range (New York Fed API, no key);
        FOMC meeting dates (Federal Reserve calendar, via events.fomc_schedule).
For each meeting month the post-meeting rate is backed out of the month's average:
    avg = (D*r_before + (N-D)*r_after) / N   (new rate effective the day after the decision)
or taken from the next month's contract when that month has no meeting. Each meeting's expected move is
split between the two nearest 25 bp outcomes and chained across meetings.
"""
import calendar, json, urllib.request
import pandas as pd
import yfinance as yf

CODES = 'FGHJKMNQUVXZ'
UA = {'User-Agent': 'Mozilla/5.0 (markets-monitor)'}

def nyfed_effr():
    req = urllib.request.Request('https://markets.newyorkfed.org/api/rates/unsecured/effr/last/1.json', headers=UA)
    with urllib.request.urlopen(req, timeout=20) as r:
        x = json.load(r)['refRates'][0]
    return {'effr': float(x['percentRate']), 'date': x['effectiveDate'], 'lo': float(x['targetRateFrom']), 'hi': float(x['targetRateTo'])}

def symbol(y, m): return f'ZQ{CODES[m - 1]}{str(y)[-2:]}.CBT'

def build(now, meetings, errors):
    """meetings: list of pd.Timestamp decision days (ET)."""
    try: ff = nyfed_effr()
    except Exception as e: errors.append(f'fedwatch: NY Fed EFFR unavailable ({e})'); return None
    today = now.tz_convert('America/New_York').normalize()
    mts = sorted({m.normalize() for m in meetings if m.normalize() >= today})[:8]
    if not mts: errors.append('fedwatch: no upcoming FOMC dates'); return None
    months = pd.period_range(today.tz_localize(None).to_period('M'), (mts[-1] + pd.DateOffset(months=1)).tz_localize(None).to_period('M'), freq='M')
    syms = {p: symbol(p.year, p.month) for p in months}
    df = yf.download(list(syms.values()), period='10d', interval='1d', group_by='ticker', auto_adjust=False, progress=False, threads=True)
    px = {}
    for p, s in syms.items():
        try:
            c = (df[s] if isinstance(df.columns, pd.MultiIndex) else df)['Close'].dropna()
            if len(c): px[p] = float(c.iloc[-1])
        except Exception: pass
    if not px: errors.append('fedwatch: no fed funds futures prices'); return None
    avg = {p: round(100 - v, 4) for p, v in px.items()}
    mt_month = {m.tz_localize(None).to_period('M'): m for m in mts}
    spread = ff['effr'] - (ff['lo'] + ff['hi']) / 2           # EFFR sits a few bp off the range midpoint
    r_start = ff['effr']
    dist = {0: 1.0}                                            # steps of 25 bp vs current range -> probability
    out = []
    for m in mts:
        p = m.tz_localize(None).to_period('M'); N = calendar.monthrange(m.year, m.month)[1]; D = m.day
        nxt = p + 1
        if nxt in avg and nxt not in mt_month: r_end = avg[nxt]
        elif p in avg and N - D > 0: r_end = (avg[p] * N - r_start * D) / (N - D)
        else: errors.append(f'fedwatch: missing contract for {p}'); break
        x = (r_end - r_start) / 0.25
        k = int(x // 1); frac = x - k
        new = {}
        for s_, pr in dist.items():
            for step, w in ((k, 1 - frac), (k + 1, frac)):
                if w > 1e-9: new[s_ + step] = new.get(s_ + step, 0) + pr * w
        dist = {s_: v for s_, v in new.items() if v > 0.0005}
        tot = sum(dist.values()); dist = {s_: v / tot for s_, v in dist.items()}
        probs = [{'lo': round(ff['lo'] + 0.25 * s_, 2), 'hi': round(ff['hi'] + 0.25 * s_, 2), 'steps': s_, 'p': round(v, 4)} for s_, v in sorted(dist.items())]
        out.append({'date': m.date().isoformat(), 'implied_rate': round(r_end, 3), 'chg_bp_vs_now': round((r_end - ff['effr']) * 100, 1),
                    'move_bp': round((r_end - r_start) * 100, 1), 'p_cut': round(sum(v for s_, v in dist.items() if s_ < 0), 4),
                    'p_hold': round(dist.get(0, 0), 4), 'p_hike': round(sum(v for s_, v in dist.items() if s_ > 0), 4), 'probs': probs})
        r_start = r_end
    return {'effr': ff['effr'], 'effr_date': ff['date'], 'range': [ff['lo'], ff['hi']], 'spread_to_mid': round(spread, 3),
            'contracts': [{'month': str(p), 'symbol': syms[p], 'price': px.get(p), 'implied': avg.get(p)} for p in months],
            'meetings': out, 'source': 'Fed funds futures (CBOT, via Yahoo Finance) · EFFR: New York Fed · dates: Federal Reserve',
            'method': 'CME FedWatch-style: implied post-meeting rate from 30-day fed funds futures, split between adjacent 25 bp outcomes and chained across meetings. Approximation, not CME data.'}
