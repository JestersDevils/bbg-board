// Pure functions: Alpaca answers in, display rows out.
window.MM_CALC = (() => {
  const day = (t) => (t ? String(t).slice(0, 10) : null);
  const r2 = (x) => Math.round(x * 100) / 100;

  function flatten(snaps) {
    return Object.keys(snaps || {}).sort().map((sym) => {
      const s = snaps[sym] || {}, db = s.dailyBar || {}, pb = s.prevDailyBar || {}, mb = s.minuteBar || {};
      return { symbol: sym, session_date: day(db.t), open: db.o ?? null, high: db.h ?? null, low: db.l ?? null, close: db.c ?? null,
        volume: db.v ?? null, prev_date: day(pb.t), prev_close: pb.c ?? null, last_bar_time: mb.t ?? null, last_bar_close: mb.c ?? null };
    });
  }

  function board(rows) {
    const ok = (a, b) => a != null && b != null && b !== 0;
    return rows.map((q) => Object.assign({}, q, {
      last: q.close,
      chg: ok(q.close, q.prev_close) ? r2(q.close - q.prev_close) : null,
      chg_pct: ok(q.close, q.prev_close) ? r2((q.close / q.prev_close - 1) * 100) : null,
    }));
  }

  function openings(eq, overnight, clock, symbols) {
    const c = clock || {};
    const off = /^[+-]\d\d:\d\d$/.test((c.next_open || '').slice(-6)) ? c.next_open.slice(-6) : '-05:00';
    const nextDate = (c.next_open || '').slice(0, 10);
    return symbols.map((sym) => {
      const q = eq.find((r) => r.symbol === sym); if (!q) return null;
      const o = overnight.find((r) => r.symbol === sym) || {};
      const row = { symbol: sym, on24_px: o.last_bar_close ?? null, on24_time: o.last_bar_time ?? null };
      if (c.is_open) {
        Object.assign(row, { mode: 'live', session_date: q.session_date, prev_close: q.prev_close, open: q.open, high: q.high, low: q.low,
          close: q.close, ref_close: q.prev_close, indicated: q.open, basis: 'Actual open', as_of: null });
      } else {
        const pre = q.session_date === nextDate;
        const s = pre ? { date: q.prev_date, prev_close: null, open: null, high: null, low: null, close: q.prev_close }
                      : { date: q.session_date, prev_close: q.prev_close, open: q.open, high: q.high, low: q.low, close: q.close };
        const closeT = Date.parse(s.date + 'T16:00:00' + off);
        const preStart = Date.parse(nextDate + 'T04:00:00' + off);
        const best = [
          { t: q.last_bar_time, px: q.last_bar_close, venue: 'ext' },
          { t: o.last_bar_time, px: o.last_bar_close, venue: 'Overnight (24h venue)' },
        ].filter((x) => x.t && x.px != null && Date.parse(x.t) > closeT).sort((a, b) => Date.parse(b.t) - Date.parse(a.t))[0];
        Object.assign(row, { mode: 'closed', session_date: s.date, prev_close: s.prev_close, open: s.open, high: s.high, low: s.low,
          close: s.close, ref_close: s.close, indicated: best ? best.px : s.close,
          basis: !best ? 'No trades since close' : best.venue !== 'ext' ? best.venue : Date.parse(best.t) >= preStart ? 'Pre-market' : 'After-hours',
          as_of: best ? best.t : null });
      }
      row.day_chg_pct = row.close != null && row.prev_close ? r2((row.close / row.prev_close - 1) * 100) : null;
      row.gap = row.indicated != null && row.ref_close != null ? r2(row.indicated - row.ref_close) : null;
      row.gap_pct = row.indicated != null && row.ref_close ? r2((row.indicated / row.ref_close - 1) * 100) : null;
      return row;
    }).filter(Boolean);
  }

  function curve(treasuries, buckets) {
    return Object.keys(buckets).map((sym) => {
      const q = treasuries.find((r) => r.symbol === sym);
      if (!q || q.close == null || !q.prev_close) return null;
      const pct = (q.close / q.prev_close - 1) * 100, dur = buckets[sym][1];
      return { symbol: sym, bucket: buckets[sym][0], duration: dur, last: q.close, chg_pct: r2(pct), dy_bp: Math.round((-pct / dur) * 1000) / 10 };
    }).filter(Boolean);
  }

  const etFmt = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  function et(t) {
    const p = Object.fromEntries(etFmt.formatToParts(new Date(t)).map((x) => [x.type, x.value]));
    return { date: `${p.year}-${p.month}-${p.day}`, min: (+p.hour % 24) * 60 + +p.minute };
  }
  function intraday(barsBySym) {
    const rows = [];
    Object.entries(barsBySym || {}).forEach(([sym, list]) => list.forEach((b) => rows.push(Object.assign({ symbol: sym, t: b.t, o: b.o, c: b.c }, et(b.t)))));
    rows.sort((a, b) => Date.parse(a.t) - Date.parse(b.t));
    const reg = (r) => r.min >= 570 && r.min < 960;
    const dates = [...new Set(rows.filter(reg).map((r) => r.date))].sort();
    const d = dates[dates.length - 1], prev = dates[dates.length - 2];
    if (!d) return { session: null, points: [] };
    const points = [...new Set(rows.map((r) => r.symbol))].sort().flatMap((sym) => {
      const mine = rows.filter((r) => r.symbol === sym);
      const pr = mine.filter((r) => r.date === prev && reg(r)), tr = mine.filter((r) => r.date === d && reg(r));
      const base = pr.length ? pr[pr.length - 1].c : tr.length ? tr[0].o : null;
      return mine.filter((r) => r.date === d && r.min >= 240 && r.min < 1200)
        .map((r) => ({ symbol: sym, t: Date.parse(r.t), minute: r.min, regular: reg(r), close: r.c, pct: base ? Math.round((r.c / base - 1) * 10000) / 100 : null }));
    });
    return { session: d, points };
  }
  return { flatten, board, openings, curve, intraday };
})();
