// Optional source: Alpaca market data with the user's own keys. Uses ETF proxies (no futures/yields on Alpaca).
window.MM_ALPACA = {
  label: 'Alpaca (your API keys · ETF proxies)',
  needsKeys: true,
  async load() {
    const C = MM_CONFIG, API = MM_API, K = MM_CALC, s = API.settings(), g = C.groups;
    if (!API.hasCredentials()) throw Object.assign(new Error('Add your Alpaca API key ID and secret in SETTINGS, or switch Data source to the free snapshot.'), { needsKeys: true });
    const syms = [...new Set(Object.values(g).flat())];
    const errors = [];
    const job = async (fn, optional) => { try { return await fn(); } catch (e) { if (!optional) errors.push(e.message); return undefined; } };
    const [snaps, over, clock, bars] = await Promise.all([
      job(() => API.snapshots(syms, s.feed)), job(() => API.snapshots(C.openSymbols, 'overnight'), true),
      job(() => API.clock()), job(() => API.bars(C.openSymbols, s.intradayFeed, 5)),
    ]);
    if (!snaps) throw new Error(errors[0] || 'Alpaca returned no data.');
    const flat = K.flatten(snaps), board = K.board(flat);
    const quotes = {};
    board.forEach((q) => { quotes[q.symbol] = Object.assign({ display: q.symbol, name: C.names[q.symbol] || q.symbol, kind: 'cash', time: q.last_bar_time },
      q, C.groups.fx.includes(q.symbol) ? { usd_up: q.symbol === 'UUP' ? 1 : -1 } : {}); });
    const openings = clock ? K.openings(flat, over ? K.flatten(over) : [], clock, C.openSymbols).map((r) => Object.assign(r, {
      display: r.symbol, name: C.names[r.symbol], fut_display: '24h venue', fut_last: r.on24_px, fut_time: r.on24_time })) : [];
    const cv = K.curve(flat, C.treasuryBuckets);
    const ief = cv.find((r) => r.symbol === 'IEF'), shy = cv.find((r) => r.symbol === 'SHY');
    let intraday = null;
    if (bars) {
      const it = K.intraday(bars);
      const reg = it.points.filter((p) => p.regular);
      intraday = { title: 'INTRADAY · % FROM PRIOR CLOSE (' + s.intradayFeed.toUpperCase() + ')',
        series: C.openSymbols.map((sym) => ({ symbol: sym, display: sym, color: C.lineColors[sym],
          points: it.points.filter((p) => p.symbol === sym && p.pct != null).map((p) => [p.t, p.pct, p.close]) })),
        shade: reg.length ? [Math.min(...reg.map((p) => p.t)), Math.max(...reg.map((p) => p.t)) + 9e5] : null };
    }
    return {
      provider: 'alpaca', generated_at: new Date().toISOString(),
      source: 'Alpaca market data', delay_note: ({ delayed_sip: 'Consolidated, 15-min delayed', iex: 'IEX real-time', sip: 'SIP real-time' })[s.feed] || s.feed,
      clock: clock || null, quotes,
      groups: { tape: C.tape, indices: g.indices, futures: [], sectors: g.sectors, megacaps: g.megacaps, fx: g.fx, commodities: g.commodities, yields: [] },
      openings, intraday, errors,
      curve: { kind: 'etf', rows: cv, slope: ief && shy ? Math.round((ief.dy_bp - shy.dy_bp) * 10) / 10 : null },
    };
  },
};
