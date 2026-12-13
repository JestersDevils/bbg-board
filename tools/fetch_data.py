#!/usr/bin/env python3
"""Builds market.json for the monitor from free sources.

Sources
  * Yahoo Finance via yfinance (https://github.com/ranaroussi/yfinance): indices, index futures,
    Dollar Index, FX, commodity futures, Treasury yields, sector ETFs, mega-caps.
  * US Treasury daily par yield curve (home.treasury.gov): official curve, 1M-30Y.
  * NYSE calendar via pandas_market_calendars (https://github.com/rsheftel/pandas_market_calendars).
Usage: python tools/fetch_data.py out/market.json
"""
import io, json, math, sys, datetime as dt, traceback, urllib.request
import pandas as pd
import yfinance as yf
import pandas_market_calendars as mcal

ET = 'America/New_York'
NOW = pd.Timestamp.now(tz='UTC')

# ---- symbols ------------------------------------------------------------------------------
Q = {}  # yahoo symbol -> (display, name, kind)
def add(group, items, kind):
    for sym, disp, name in items: Q[sym] = (disp, name, kind)
    GROUPS[group] = [s for s, _, _ in items]
GROUPS = {}
add('indices', [('^GSPC', 'SPX', 'S&P 500'), ('^NDX', 'NDX', 'Nasdaq 100'), ('^DJI', 'INDU', 'Dow Jones 30'), ('^RUT', 'RTY', 'Russell 2000'), ('^VIX', 'VIX', 'CBOE Volatility')], 'cash')
add('futures', [('ES=F', 'ES1', 'E-mini S&P 500'), ('NQ=F', 'NQ1', 'E-mini Nasdaq 100'), ('YM=F', 'YM1', 'E-mini Dow'), ('RTY=F', 'RTY1', 'E-mini Russell 2000'), ('ZN=F', 'TY1', '10Y T-Note'), ('ZB=F', 'US1', 'T-Bond')], 'fut')
add('sectors', [(s, s, n) for s, n in [('XLK', 'Technology'), ('XLC', 'Communication'), ('XLY', 'Cons. Discretionary'), ('XLF', 'Financials'), ('XLI', 'Industrials'), ('XLV', 'Health Care'), ('XLE', 'Energy'), ('XLB', 'Materials'), ('XLP', 'Cons. Staples'), ('XLU', 'Utilities'), ('XLRE', 'Real Estate')]], 'cash')
add('megacaps', [(s, s, n) for s, n in [('AAPL', 'Apple'), ('MSFT', 'Microsoft'), ('NVDA', 'Nvidia'), ('AMZN', 'Amazon'), ('GOOGL', 'Alphabet'), ('META', 'Meta'), ('AVGO', 'Broadcom'), ('TSLA', 'Tesla')]], 'cash')
add('fx', [('DX-Y.NYB', 'DXY', 'US Dollar Index'), ('EURUSD=X', 'EURUSD', 'Euro'), ('JPY=X', 'USDJPY', 'Japanese yen'), ('GBPUSD=X', 'GBPUSD', 'British pound'), ('CAD=X', 'USDCAD', 'Canadian dollar'), ('CHF=X', 'USDCHF', 'Swiss franc'), ('CNY=X', 'USDCNY', 'Chinese yuan'), ('MXN=X', 'USDMXN', 'Mexican peso')], 'fx')
add('commodities', [('CL=F', 'CL1', 'WTI crude'), ('BZ=F', 'CO1', 'Brent crude'), ('NG=F', 'NG1', 'Natural gas'), ('RB=F', 'XB1', 'RBOB gasoline'), ('HO=F', 'HO1', 'Heating oil'),
                    ('GC=F', 'GC1', 'Gold'), ('SI=F', 'SI1', 'Silver'), ('HG=F', 'HG1', 'Copper'), ('PL=F', 'PL1', 'Platinum'),
                    ('ZC=F', 'C 1', 'Corn'), ('ZW=F', 'W 1', 'Wheat'), ('ZS=F', 'S 1', 'Soybeans')], 'fut')
add('yields', [('^IRX', 'US 3M', '13-week T-bill'), ('2YY=F', 'US 2Y', '2-year (CBOT yield)'), ('^FVX', 'US 5Y', '5-year'), ('^TNX', 'US 10Y', '10-year'), ('^TYX', 'US 30Y', '30-year')], 'yield')
USD_BASE = {'DX-Y.NYB', 'JPY=X', 'CAD=X', 'CHF=X', 'CNY=X', 'MXN=X'}  # quote up = USD stronger
PAIRS = [('^GSPC', 'ES=F'), ('^NDX', 'NQ=F'), ('^DJI', 'YM=F'), ('^RUT', 'RTY=F')]
TAPE = ['ES=F', 'NQ=F', 'YM=F', 'RTY=F', '^VIX', '^TNX', 'DX-Y.NYB', 'CL=F', 'GC=F', 'HG=F', 'NG=F']
COLORS = {'ES=F': '#ffa028', 'NQ=F': '#33ccff', 'YM=F': '#e6e6e6', 'RTY=F': '#ff66cc'}
ERRORS = []

def num(x, nd=4):
    try:
        x = float(x)
        return None if math.isnan(x) or math.isinf(x) else round(x, nd)
    except Exception:
        return None

def frames(df, syms):
    """yf.download(group_by='ticker') -> {sym: DataFrame}"""
    out = {}
    for s in syms:
        try:
            f = df[s] if isinstance(df.columns, pd.MultiIndex) else df
            f = f.dropna(subset=['Close'])
            if len(f): out[s] = f
        except Exception:
            pass
    return out

import tempfile
try: yf.set_tz_cache_location(tempfile.mkdtemp())   # private cache: avoids 'database is locked'
except Exception: pass

def download(syms, **kw):
    df = yf.download(syms, group_by='ticker', auto_adjust=False, progress=False, threads=True, **kw)
    out = frames(df, syms)
    for s in [s for s in syms if s not in out]:          # retry misses one at a time
        try:
            one = frames(yf.download([s], group_by='ticker', auto_adjust=False, progress=False, threads=False, **kw), [s])
            out.update(one)
        except Exception:
            pass
    return out

# ---- clock --------------------------------------------------------------------------------
def clock():
    nyse = mcal.get_calendar('NYSE')
    sched = nyse.schedule(start_date=(NOW - pd.Timedelta(days=10)).date(), end_date=(NOW + pd.Timedelta(days=10)).date())
    is_open = bool(((sched.market_open <= NOW) & (NOW < sched.market_close)).any())
    nxt_open = sched.market_open[sched.market_open > NOW]
    nxt_close = sched.market_close[sched.market_close > NOW]
    done = sched[sched.market_close <= NOW]
    cur = sched[(sched.market_open <= NOW) & (NOW < sched.market_close)]
    return {
        'is_open': is_open,
        'next_open': nxt_open.iloc[0].tz_convert(ET).isoformat() if len(nxt_open) else None,
        'next_close': nxt_close.iloc[0].tz_convert(ET).isoformat() if len(nxt_close) else None,
        'last_session': {'date': str(done.index[-1].date()), 'open': done.market_open.iloc[-1], 'close': done.market_close.iloc[-1]} if len(done) else None,
        'current_session': {'date': str(cur.index[-1].date()), 'open': cur.market_open.iloc[-1], 'close': cur.market_close.iloc[-1]} if len(cur) else None,
    }

# ---- quotes -------------------------------------------------------------------------------
def build_quotes(daily, intra):
    quotes = {}
    for sym, (disp, name, kind) in Q.items():
        d = daily.get(sym)
        if d is None or len(d) < 2:
            ERRORS.append(f'{sym}: no daily data'); continue
        last_row, prev_row = d.iloc[-1], d.iloc[-2]
        i = intra.get(sym)
        last, t = num(last_row['Close']), d.index[-1]
        ext = None
        if i is not None and len(i):
            il, it = num(i['Close'].iloc[-1]), i.index[-1]
            if kind in ('fut', 'fx', 'yield'):
                last, t = il, it                      # trades ~24h: latest print is the price
            elif it.tz_convert(ET).date() >= d.index[-1].date() and il is not None:
                ext = {'last': il, 'time': it.isoformat()}  # stocks/indices: keep regular close, note extended print
        prev = num(prev_row['Close'])
        q = {'symbol': sym, 'display': disp, 'name': name, 'kind': kind, 'last': last, 'prev_close': prev,
             'open': num(last_row['Open']), 'high': num(last_row['High']), 'low': num(last_row['Low']),
             'volume': num(last_row.get('Volume'), 0) if kind != 'yield' else None,
             'session_date': str(d.index[-1].date()), 'time': pd.Timestamp(t).isoformat()}
        if last is not None and prev:
            if kind == 'yield':
                q['chg_bp'] = round((last - prev) * 100, 1); q['chg'] = round(last - prev, 3); q['chg_pct'] = None
            else:
                q['chg'] = num(last - prev); q['chg_pct'] = round((last / prev - 1) * 100, 2)
        if ext and last:
            q['ext_last'] = ext['last']; q['ext_time'] = ext['time']; q['ext_chg_pct'] = round((ext['last'] / last - 1) * 100, 2)
        if kind == 'fx' or sym == 'DX-Y.NYB': q['usd_up'] = 1 if sym in USD_BASE else -1
        quotes[sym] = q
    return quotes

def price_at(frame, when):
    f = frame[frame.index <= when]
    return (num(f['Close'].iloc[-1]), f.index[-1]) if len(f) else (None, None)

def build_openings(daily, intra, clk, quotes):
    rows = []
    sess = clk['current_session'] if clk['is_open'] else clk['last_session']
    for idx, fut in PAIRS:
        d, fi = daily.get(idx), intra.get(fut)
        if d is None or not sess: continue
        disp, name, _ = Q[idx]
        dates = [str(x.date()) for x in d.index]
        if sess['date'] not in dates:
            ERRORS.append(f'{idx}: no bar for {sess["date"]}'); continue
        k = dates.index(sess['date']); bar = d.iloc[k]; prev = d.iloc[k - 1] if k else None
        row = {'symbol': idx, 'display': disp, 'name': name, 'fut_symbol': fut, 'fut_display': Q[fut][0], 'session_date': sess['date'],
               'prev_close': num(prev['Close']) if prev is not None else None, 'open': num(bar['Open']), 'high': num(bar['High']),
               'low': num(bar['Low']), 'close': num(bar['Close'])}
        fut_last = quotes.get(fut, {}).get('last')
        row['fut_last'] = fut_last; row['fut_time'] = quotes.get(fut, {}).get('time')
        if clk['is_open']:
            row.update(mode='live', ref_close=row['prev_close'], indicated=row['open'], basis='Actual open', as_of=None)
            row['close'] = quotes.get(idx, {}).get('last', row['close'])
        else:
            ref, ref_t = price_at(fi, sess['close']) if fi is not None else (None, None)
            row['fut_ref'] = ref; row['fut_ref_time'] = ref_t.isoformat() if ref_t is not None else None
            if ref and fut_last and row['close']:
                row.update(mode='closed', ref_close=row['close'], indicated=round(row['close'] * fut_last / ref, 2),
                           basis=f'{Q[fut][0]} futures since 4pm', as_of=row['fut_time'])
            else:
                row.update(mode='closed', ref_close=row['close'], indicated=None, basis='Futures unavailable', as_of=None)
        if row['close'] is not None and row['prev_close']:
            row['day_chg_pct'] = round((row['close'] / row['prev_close'] - 1) * 100, 2)
        if row.get('indicated') is not None and row.get('ref_close'):
            row['gap'] = round(row['indicated'] - row['ref_close'], 2)
            row['gap_pct'] = round((row['indicated'] / row['ref_close'] - 1) * 100, 2)
        rows.append(row)
    return rows

def build_intraday(intra, clk, daily):
    """Index futures over the last ~24h, % vs their price at the last 4pm cash close."""
    sess = clk['last_session']
    if not sess: return None
    ref_time = sess['close']
    if clk['is_open'] and clk['current_session']: ref_time = sess['close']
    start = NOW - pd.Timedelta(hours=26)
    series = []
    for _, fut in PAIRS:
        f = intra.get(fut)
        if f is None: continue
        ref, _ = price_at(f, ref_time)
        f = f[f.index >= start]
        if not ref or not len(f): continue
        pts = [[int(ts.timestamp() * 1000), round((c / ref - 1) * 100, 3), num(c, 2)] for ts, c in zip(f.index, f['Close'])]
        series.append({'symbol': fut, 'display': Q[fut][0], 'color': COLORS[fut], 'points': pts})
    shade = None
    cs = clk['current_session'] or sess
    shade = [int(cs['open'].timestamp() * 1000), int(cs['close'].timestamp() * 1000)]
    return {'title': 'INDEX FUTURES · LAST 24H · % VS LAST 4PM CLOSE', 'ref_time': ref_time.isoformat(), 'series': series, 'shade': shade}

# ---- Treasury curve ----------------------------------------------------------------------
TENORS = [('1 Mo', '1M', 1/12), ('2 Mo', '2M', 2/12), ('3 Mo', '3M', .25), ('4 Mo', '4M', 1/3), ('6 Mo', '6M', .5), ('1 Yr', '1Y', 1), ('2 Yr', '2Y', 2), ('3 Yr', '3Y', 3),
          ('5 Yr', '5Y', 5), ('7 Yr', '7Y', 7), ('10 Yr', '10Y', 10), ('20 Yr', '20Y', 20), ('30 Yr', '30Y', 30)]
def treasury_curve():
    frames_ = []
    for yr in sorted({NOW.year, (NOW - pd.Timedelta(days=45)).year}):
        url = ('https://home.treasury.gov/resource-center/data-chart-center/interest-rates/daily-treasury-rates.csv/'
               f'{yr}/all?type=daily_treasury_yield_curve&field_tdr_date_value={yr}&page&_format=csv')
        req = urllib.request.Request(url, headers={'User-Agent': 'Mozilla/5.0 (markets-monitor)'})
        with urllib.request.urlopen(req, timeout=30) as r:
            frames_.append(pd.read_csv(io.StringIO(r.read().decode('utf-8'))))
    df = pd.concat(frames_)
    df['Date'] = pd.to_datetime(df['Date'])
    df = df.sort_values('Date', ascending=False).drop_duplicates('Date').reset_index(drop=True)
    cur, prev = df.iloc[0], df.iloc[1]
    month = df[df['Date'] <= cur['Date'] - pd.Timedelta(days=30)].iloc[0]
    pts = []
    for col, tenor, yrs in TENORS:
        if col in df.columns and not pd.isna(cur.get(col)):
            pts.append({'tenor': tenor, 'years': round(yrs, 4), 'y': num(cur[col], 3), 'prev_y': num(prev.get(col), 3), 'month_y': num(month.get(col), 3)})
    return {'date': str(cur['Date'].date()), 'prev_date': str(prev['Date'].date()), 'month_date': str(month['Date'].date()), 'points': pts,
            'source': 'U.S. Treasury daily par yield curve'}

# ---- main ---------------------------------------------------------------------------------
def main(out):
    syms = list(Q)
    clk = clock()
    daily = download(syms, period='10d', interval='1d')
    intra = download(syms, period='5d', interval='5m', prepost=True)
    quotes = build_quotes(daily, intra)
    try: openings = build_openings(daily, intra, clk, quotes)
    except Exception: openings = []; ERRORS.append('openings: ' + traceback.format_exc(limit=1))
    try: intraday = build_intraday(intra, clk, daily)
    except Exception: intraday = None; ERRORS.append('intraday: ' + traceback.format_exc(limit=1))
    curve = {'kind': 'yields', 'live': [s for s in GROUPS['yields'] if s in quotes]}
    try: curve['official'] = treasury_curve()
    except Exception as e: ERRORS.append(f'treasury curve: {e}')
    off = curve.get('official')
    if '2YY=F' not in quotes and off:                    # Yahoo has no live 2Y: use the official close
        p2 = next((p for p in off['points'] if p['tenor'] == '2Y'), None)
        if p2 and p2['y'] is not None:
            disp, name, _ = Q['2YY=F']
            quotes['2YY=F'] = {'symbol': '2YY=F', 'display': disp, 'name': '2-year (Treasury close)', 'kind': 'yield', 'last': p2['y'],
                               'prev_close': p2['prev_y'], 'chg': round(p2['y'] - p2['prev_y'], 3) if p2['prev_y'] is not None else None,
                               'chg_bp': round((p2['y'] - p2['prev_y']) * 100, 1) if p2['prev_y'] is not None else None, 'chg_pct': None,
                               'time': off['date'] + 'T16:00:00-05:00', 'session_date': off['date']}
            if '2YY=F' not in curve['live']: curve['live'].insert(1, '2YY=F')
            ERRORS[:] = [e for e in ERRORS if not e.startswith('2YY=F')]
    t10, t2 = quotes.get('^TNX'), quotes.get('2YY=F')
    if t10 and t2 and t10['last'] is not None and t2['last'] is not None:
        sp = round((t10['last'] - t2['last']) * 100, 1)
        sp_prev = round((t10['prev_close'] - t2['prev_close']) * 100, 1) if t10['prev_close'] and t2['prev_close'] else None
        curve['spread_2s10s'] = {'value': sp, 'chg_bp': round(sp - sp_prev, 1) if sp_prev is not None else None}
    for k in ('last_session', 'current_session'):
        if clk[k]: clk[k] = {'date': clk[k]['date'], 'open': clk[k]['open'].isoformat(), 'close': clk[k]['close'].isoformat()}
    try:
        sys.path.insert(0, __import__('os').path.dirname(__file__))
        import events
        ev = events.build_all(NOW, ERRORS)
        try:
            import fedwatch
            fomc, _ = events.cached('fomc_schedule', 24, events.fomc_schedule, ERRORS)
            dates = sorted({pd.Timestamp(e['time']).tz_convert(ET).normalize() for e in (fomc or []) if e['title'].startswith('FOMC rate')})
            ev['fedwatch'] = fedwatch.build(NOW, dates, ERRORS)
        except Exception:
            ERRORS.append('fedwatch: ' + traceback.format_exc(limit=2))
    except Exception:
        ev = {}; ERRORS.append('events: ' + traceback.format_exc(limit=2))
    data = {'version': 1, 'provider': 'snapshot', **ev, 'generated_at': NOW.isoformat(),
            'source': 'Yahoo Finance (via yfinance) · U.S. Treasury · NYSE calendar',
            'delay_note': 'Snapshot refreshed ~every 10 min; exchange data may lag 10–15 min',
            'clock': clk, 'quotes': quotes, 'groups': dict(GROUPS, tape=TAPE), 'openings': openings,
            'curve': curve, 'intraday': intraday, 'errors': ERRORS}
    with open(out, 'w') as f: json.dump(data, f, separators=(',', ':'), default=str)
    evs = (data.get('calendar') or {}).get('events', []); fwd = data.get('fedwatch') or {}
    print(f"calendar: {len(evs)} events, {sum(1 for e in evs if e.get('actual'))} with actual, {sum(1 for e in evs if e.get('surprise'))} vs forecast; "
          f"fedwatch: {len(fwd.get('meetings', []))} meetings, contracts priced {sum(1 for c in fwd.get('contracts', []) if c.get('price'))}")
    print(f'wrote {out}: {len(quotes)} quotes, {len(openings)} openings, curve={"official" in curve}, errors={len(ERRORS)}')
    for e in ERRORS[:20]: print('  !', e)

if __name__ == '__main__':
    main(sys.argv[1] if len(sys.argv) > 1 else 'market.json')
