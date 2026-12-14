"""Alpaca access, set up the same way as the Trading_Strategies app (alpaca-py, paper account, IEX feed).

Keys come from GitHub secrets: ALPACA_KEY_ID (or ALPACA_API_KEY) and ALPACA_SECRET_KEY."""
import json, os, urllib.request

_ALPACA = {}

def _clean(v):
    return (v or '').strip().strip('"').strip("'").strip()

def _alpaca_creds():
    kid = _clean(os.environ.get('ALPACA_KEY_ID') or os.environ.get('ALPACA_API_KEY'))
    return kid, _clean(os.environ.get('ALPACA_SECRET_KEY'))

def _clients():
    """alpaca-py clients exactly as Trading_Strategies builds them; checks the keys once against the paper account."""
    if 'clients' in _ALPACA: return _ALPACA['clients']
    from alpaca.data.historical import StockHistoricalDataClient
    from alpaca.trading.client import TradingClient
    kid, sec = _alpaca_creds()
    data = StockHistoricalDataClient(api_key=kid, secret_key=sec)
    trade = TradingClient(api_key=kid, secret_key=sec, paper=True)
    try:
        acct = trade.get_account()
        print(f'alpaca venue: paper account ok (status {getattr(acct, "status", "?")})')
    except Exception as e:
        print(f'alpaca venue: paper account check failed: {e}')
    _ALPACA['clients'] = (data, trade)
    return _ALPACA['clients']

def _req(path):
    """REST call to data.alpaca.markets with the same headers alpaca-py sends (used for news)."""
    kid, sec = _alpaca_creds()
    h = {'Accept': 'application/json', 'APCA-API-KEY-ID': kid, 'APCA-API-SECRET-KEY': sec}
    with urllib.request.urlopen(urllib.request.Request('https://data.alpaca.markets' + path, headers=h), timeout=20) as r:
        return json.load(r)

def _snap_dict(s):
    def q(o, *f): return {k: getattr(o, a, None) for k, a in f} if o is not None else None
    def ts(o): t = getattr(o, 'timestamp', None); return t.isoformat() if t else None
    lt, dB, pB, lq = s.latest_trade, s.daily_bar, s.previous_daily_bar, s.latest_quote
    return {'latestTrade': lt and {'p': lt.price, 't': ts(lt)},
            'latestQuote': lq and {'bp': lq.bid_price, 'ap': lq.ask_price, 't': ts(lq)},
            'dailyBar': dB and {'o': dB.open, 'h': dB.high, 'l': dB.low, 'c': dB.close, 'v': dB.volume, 't': ts(dB)},
            'prevDailyBar': pB and {'o': pB.open, 'h': pB.high, 'l': pB.low, 'c': pB.close, 'v': pB.volume, 't': ts(pB)}}

def alpaca_get(path):
    """Snapshots go through alpaca-py; other data paths (news) use the same host and headers. None without keys."""
    kid, sec = _alpaca_creds()
    if not (kid and sec): return None
    if path.startswith('/v2/stocks/snapshots'):
        from urllib.parse import urlparse, parse_qs
        from alpaca.data.requests import StockSnapshotRequest
        from alpaca.data.enums import DataFeed
        syms = parse_qs(urlparse(path).query)['symbols'][0].split(',')
        data, _ = _clients()
        res = data.get_stock_snapshot(StockSnapshotRequest(symbol_or_symbols=syms, feed=DataFeed.IEX))
        return {k: _snap_dict(v) for k, v in res.items() if v is not None}
    return _req(path)

def alpaca_hint():
    """Explain a rejected key pair without revealing it."""
    raw_k = os.environ.get('ALPACA_KEY_ID') or os.environ.get('ALPACA_API_KEY') or ''
    raw_s = os.environ.get('ALPACA_SECRET_KEY', '')
    k, c = _alpaca_creds()
    bits = [f'key id {len(k)} chars starting {k[:2]!r}', f'secret {len(c)} chars']
    if raw_k != k or raw_s != c: bits.append('values had spaces/quotes (trimmed)')
    return ' [' + '; '.join(bits) + ']'
