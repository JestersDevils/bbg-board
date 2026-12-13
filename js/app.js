(() => {
  const C = window.MM_CONFIG, API = window.MM_API, K = window.MM_CALC;
  const $ = (id) => document.getElementById(id);
  const el = (tag, props, ...kids) => { const e = document.createElement(tag); if (props) Object.assign(e, props); e.append(...kids); return e; };
  const SVGNS = 'http://www.w3.org/2000/svg';
  const svgEl = (tag, attrs) => { const e = document.createElementNS(SVGNS, tag); for (const k in attrs || {}) e.setAttribute(k, attrs[k]); return e; };

  // ---------- formatting ----------
  const bad = (v) => v == null || Number.isNaN(+v);
  const nf2 = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const fx = {
    px: (v) => (bad(v) ? '—' : nf2.format(v)),
    chg: (v) => (bad(v) ? '—' : (v > 0 ? '+' : '') + nf2.format(v)),
    pct: (v) => (bad(v) ? '—' : (v > 0 ? '+' : '') + (+v).toFixed(2) + '%'),
    bp: (v) => (bad(v) ? '—' : (v > 0 ? '+' : '') + (+v).toFixed(1)),
    vol: (v) => { if (bad(v)) return '—'; const a = Math.abs(v); return a >= 1e9 ? (v / 1e9).toFixed(2) + 'B' : a >= 1e6 ? (v / 1e6).toFixed(1) + 'M' : a >= 1e3 ? (v / 1e3).toFixed(1) + 'K' : String(v); },
    dir: (v) => (bad(v) || +v === 0 ? 'flat' : v > 0 ? 'up' : 'dn'),
    time: (t) => (t ? new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short', hour: 'numeric', minute: '2-digit' }).format(new Date(t)) : '—'),
    date: (d) => (d ? new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric' }).format(new Date(d + 'T00:00:00Z')) : '—'),
    hhmm: (m) => String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0'),
  };
  const nice = (lo, hi, n) => { // nice ticks
    if (lo === hi) { lo -= 1; hi += 1; }
    const raw = (hi - lo) / n, mag = Math.pow(10, Math.floor(Math.log10(raw))), st = [1, 2, 2.5, 5, 10].map((x) => x * mag).find((x) => x >= raw);
    const a = Math.floor(lo / st) * st, b = Math.ceil(hi / st) * st, ticks = [];
    for (let v = a; v <= b + st / 2; v += st) ticks.push(Math.round(v * 1e6) / 1e6);
    return { lo: a, hi: b, ticks };
  };

  // ---------- state ----------
  const state = { status: 'idle', errors: {}, data: {} };
  const pick = (rows, syms) => syms.map((s) => rows.find((r) => r.symbol === s)).filter(Boolean);

  function fill(tbody, rows, cols, failed) {
    if (!rows) { tbody.replaceChildren(el('tr', null, el('td', { className: 'msg', colSpan: cols.length, textContent: failed ? 'Failed to load.' : 'Loading…' }))); return; }
    tbody.replaceChildren(...rows.map((r) => el('tr', null, ...cols.map((c) => {
      const td = el('td');
      if (c.node) td.append(c.node(r)); else td.textContent = c.fmt ? c.fmt(r[c.f], r) : (r[c.f] ?? '—');
      const k = typeof c.cls === 'function' ? c.cls(r) : c.cls; if (k) td.className = k;
      return td;
    }))));
  }
  const COL = {
    sym: { f: 'symbol', cls: 'sym' }, name: { f: 'symbol', fmt: (v) => C.names[v] || '', cls: 'nm' },
    last: { f: 'last', fmt: fx.px }, chg: { f: 'chg', fmt: fx.chg, cls: (r) => fx.dir(r.chg) }, pct: { f: 'chg_pct', fmt: fx.pct, cls: (r) => fx.dir(r.chg_pct) },
    open: { f: 'open', fmt: fx.px }, high: { f: 'high', fmt: fx.px }, low: { f: 'low', fmt: fx.px }, vol: { f: 'volume', fmt: fx.vol },
  };

  // ---------- render ----------
  function render() {
    const d = state.data, err = state.errors;
    const board = d.board, clock = d.clock, ops = d.openings;
    const live = clock && clock.is_open;

    // header
    if (clock) {
      $('status').replaceChildren(el('span', { className: live ? 'open' : 'closed', textContent: live ? 'MARKET OPEN' : 'MARKET CLOSED' }),
        document.createTextNode(live ? ' closes ' + fx.time(clock.next_close) + ' ET' : ' opens ' + fx.time(clock.next_open) + ' ET'));
    }
    const s = API.settings();
    const feedName = { delayed_sip: 'Consolidated, 15-min delayed', iex: 'IEX real-time', sip: 'SIP real-time' }[s.feed] || s.feed;
    $('meta').textContent = `${feedName} · ${API.useProxy() ? 'via local server' : 'direct'} · Times ET`;
    $('oc-mode').textContent = live ? 'OPENING GAP' : 'INDICATED OPEN';

    // errors
    const msgs = [...new Set(Object.values(err).filter(Boolean))];
    $('error').hidden = !msgs.length; $('error').textContent = msgs.join('\n');

    // takeaway
    const spy = ops && ops.find((r) => r.symbol === 'SPY');
    if (spy) {
      $('takeaway').replaceChildren('S&P 500 (SPY) last session ', el('span', { className: fx.dir(spy.day_chg_pct), textContent: fx.pct(spy.day_chg_pct) }),
        ' to ' + fx.px(spy.close) + '; ' + (live ? 'opened ' : 'indicated open '), el('span', { className: fx.dir(spy.gap_pct), textContent: fx.pct(spy.gap_pct) }),
        ' (' + (live ? 'vs prior close' : spy.basis + (spy.as_of ? ', ' + fx.time(spy.as_of) + ' ET' : '')) + ').');
    }

    // tape
    if (board) $('tape').replaceChildren(...pick(board, C.tape).map((r) => el('div', { className: 'bb-tick' },
      el('b', { textContent: r.symbol }), fx.px(r.last) + ' ', el('span', { className: fx.dir(r.chg_pct), textContent: fx.pct(r.chg_pct) }))));

    // open/close
    const rows = ops || null, max = Math.max(0.25, ...(ops || []).map((r) => Math.abs(r.gap_pct || 0)));
    const bar = (r) => {
      const g = el('i', { className: 'gapbar' }), v = r.gap_pct || 0;
      g.style.width = Math.round((Math.abs(v) / max) * 60) + 'px'; g.style.background = v >= 0 ? '#3fe36b' : '#ff4d4d';
      const L = el('span'), R = el('span'); (v >= 0 ? R : L).append(g);
      return el('span', { className: 'gapwrap' }, L, R);
    };
    fill($('oc-rows'), rows, [
      COL.sym, COL.name, { f: 'session_date', fmt: fx.date },
      { f: 'prev_close', fmt: fx.px }, { f: 'open', fmt: fx.px }, { f: 'high', fmt: fx.px }, { f: 'low', fmt: fx.px }, { f: 'close', fmt: fx.px },
      { f: 'day_chg_pct', fmt: fx.pct, cls: (r) => fx.dir(r.day_chg_pct) },
      { f: 'on24_px', fmt: (v, r) => fx.px(v) + (r.on24_time ? ' · ' + fx.time(r.on24_time) : ''), cls: 'nm' },
      { f: 'indicated', fmt: fx.px, cls: (r) => fx.dir(r.gap) }, { f: 'gap', fmt: fx.chg, cls: (r) => fx.dir(r.gap) },
      { f: 'gap_pct', fmt: fx.pct, cls: (r) => fx.dir(r.gap_pct) }, { node: bar, cls: 'l' },
      { f: 'basis', cls: 'l' }, { f: 'as_of', fmt: (v) => (v ? fx.time(v) : '—') },
    ], err.eq || err.clock);

    // board tables
    const sub = (syms) => (board ? pick(board, syms) : null);
    fill($('idx-rows'), sub(C.groups.indices), [COL.sym, COL.name, COL.last, COL.chg, COL.pct, COL.open, COL.high, COL.low, COL.vol], err.eq);
    fill($('mega-rows'), sub(C.groups.megacaps), [COL.sym, COL.name, COL.last, COL.chg, COL.pct, COL.high, COL.low, COL.vol], err.eq);
    fill($('cmdty-rows'), sub(C.groups.commodities), [COL.sym, COL.name, COL.last, COL.chg, COL.pct, COL.high, COL.low], err.eq);
    fill($('fx-rows'), sub(C.groups.fx), [COL.sym, COL.name, COL.last, COL.chg, COL.pct,
      { f: 'chg_pct', fmt: (v, r) => (!v ? '—' : (r.symbol === 'UUP') === (v > 0) ? 'USD stronger' : 'USD weaker'),
        cls: (r) => 'l ' + (!r.chg_pct ? 'flat' : (r.symbol === 'UUP') === (r.chg_pct > 0) ? 'up' : 'dn') }], err.eq);
    const uup = board && board.find((r) => r.symbol === 'UUP');
    $('dxy-last').textContent = uup ? fx.px(uup.last) : '—';
    $('dxy-chg').textContent = uup ? fx.pct(uup.chg_pct) : '—'; $('dxy-chg').className = uup ? fx.dir(uup.chg_pct) : '';

    // sectors heatmap
    if (board) {
      const secs = pick(board, C.groups.sectors).sort((a, b) => (b.chg_pct ?? -99) - (a.chg_pct ?? -99));
      const mix = (v) => { if (v == null) return '#222'; const t = Math.min(1, Math.abs(v) / 2), to = v >= 0 ? [15, 138, 53] : [179, 38, 30];
        return `rgb(${to.map((c) => Math.round(26 + (c - 26) * t)).join(',')})`; };
      $('sector-heat').replaceChildren(...secs.map((r) => { const d2 = el('div', { className: 'bb-cell' },
        el('span', { className: 's', textContent: r.symbol + ' ' + fx.pct(r.chg_pct) }), el('span', { className: 'n', textContent: C.names[r.symbol] }));
        d2.style.background = mix(r.chg_pct); return d2; }));
    }

    // curve
    const cv = d.curve;
    fill($('curve-rows'), cv || null, [COL.sym, { f: 'bucket', cls: 'l' }, { f: 'duration', fmt: (v) => v.toFixed(1) }, COL.last,
      { f: 'chg_pct', fmt: fx.pct, cls: (r) => fx.dir(r.chg_pct) }, { f: 'dy_bp', fmt: fx.bp, cls: (r) => fx.dir(r.dy_bp) }], err.eq);
    const ief = cv && cv.find((r) => r.symbol === 'IEF'), shy = cv && cv.find((r) => r.symbol === 'SHY');
    const slope = ief && shy ? Math.round((ief.dy_bp - shy.dy_bp) * 10) / 10 : null;
    $('slope').textContent = slope == null ? '—' : fx.bp(slope) + ' bp'; $('slope').className = fx.dir(slope);
    drawCurve($('curve-chart'), cv);
    drawIntraday($('intraday'), d.intraday, err.bars);

    $('foot').textContent = state.updated ? 'Last updated ' + state.updated.toLocaleTimeString() + (API.settings().refreshSec > 0 ? ` · auto-refresh every ${API.settings().refreshSec}s` : '') : '—';
  }

  function drawCurve(box, data) {
    if (!data || !data.length) { box.textContent = '—'; return; }
    const W = box.clientWidth || 400, H = 170, m = { t: 16, r: 10, b: 22, l: 36 };
    const ext = Math.max(1, ...data.map((d) => Math.abs(d.dy_bp))) * 1.2, sc = nice(-ext, ext, 5);
    const y = (v) => m.t + (sc.hi - v) / (sc.hi - sc.lo) * (H - m.t - m.b);
    const bw = (W - m.l - m.r) / data.length, x = (i) => m.l + i * bw + bw * 0.175;
    const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, height: H, role: 'img', 'aria-label': 'Implied daily change in Treasury yield by maturity, basis points' });
    sc.ticks.forEach((t) => { svg.append(svgEl('line', { x1: m.l, x2: W - m.r, y1: y(t), y2: y(t), stroke: t === 0 ? '#666' : '#222' }));
      const tx = svgEl('text', { x: m.l - 4, y: y(t) + 3, 'text-anchor': 'end' }); tx.textContent = t; svg.append(tx); });
    data.forEach((d, i) => {
      svg.append(svgEl('rect', { x: x(i), width: bw * 0.65, y: y(Math.max(0, d.dy_bp)), height: Math.abs(y(d.dy_bp) - y(0)), fill: d.dy_bp >= 0 ? '#3fe36b' : '#ff4d4d' }));
      const lv = svgEl('text', { x: x(i) + bw * 0.325, y: d.dy_bp >= 0 ? y(d.dy_bp) - 3 : y(d.dy_bp) + 11, 'text-anchor': 'middle', style: 'fill:#e8e8e8' }); lv.textContent = fx.bp(d.dy_bp); svg.append(lv);
      const lb = svgEl('text', { x: x(i) + bw * 0.325, y: H - 6, 'text-anchor': 'middle' }); lb.textContent = d.bucket; svg.append(lb);
    });
    box.replaceChildren(svg);
  }

  function drawIntraday(box, data, failed) {
    $('intra-date').textContent = data && data.session ? fx.date(data.session) + ' · ' + API.settings().intradayFeed.toUpperCase() : '—';
    if (!data || !data.points.length) { box.textContent = failed ? 'Failed to load.' : '—'; return; }
    const pts = data.points.filter((p) => p.pct != null);
    const W = box.clientWidth || 400, H = 240, m = { t: 8, r: 12, b: 22, l: 44 };
    const sc = nice(Math.min(0, ...pts.map((p) => p.pct)), Math.max(0, ...pts.map((p) => p.pct)), 6);
    const x = (v) => m.l + (v - 240) / 960 * (W - m.l - m.r), y = (v) => m.t + (sc.hi - v) / (sc.hi - sc.lo) * (H - m.t - m.b);
    const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, height: H, role: 'img', 'aria-label': 'Intraday % change from prior close for SPY, QQQ, DIA and IWM' });
    svg.append(svgEl('rect', { x: x(570), width: x(960) - x(570), y: m.t, height: H - m.t - m.b, fill: '#1d1d1d' }));
    sc.ticks.forEach((t) => { svg.append(svgEl('line', { x1: m.l, x2: W - m.r, y1: y(t), y2: y(t), stroke: t === 0 ? '#666' : '#222' }));
      const tx = svgEl('text', { x: m.l - 4, y: y(t) + 3, 'text-anchor': 'end' }); tx.textContent = t + '%'; svg.append(tx); });
    for (let v = 240; v <= 1200; v += W < 420 ? 240 : 120) { const tx = svgEl('text', { x: x(v), y: H - 6, 'text-anchor': v >= 1200 ? 'end' : 'middle' }); tx.textContent = fx.hhmm(v); svg.append(tx); }
    const bySym = {}; pts.forEach((p) => (bySym[p.symbol] = bySym[p.symbol] || []).push(p));
    Object.entries(bySym).forEach(([sym, list]) => svg.append(svgEl('path', { fill: 'none', 'stroke-width': 1.5, stroke: C.lineColors[sym] || '#888',
      d: list.map((p, i) => (i ? 'L' : 'M') + x(p.minute).toFixed(1) + ',' + y(p.pct).toFixed(1)).join('') })));
    const cross = svgEl('line', { y1: m.t, y2: H - m.b, stroke: '#888', 'stroke-dasharray': '2,2', visibility: 'hidden' }); svg.append(cross);
    const tip = el('div', { className: 'bb-tip', hidden: true });
    const mins = [...new Set(pts.map((p) => p.minute))].sort((a, b) => a - b);
    svg.addEventListener('pointermove', (ev) => {
      const r = svg.getBoundingClientRect(), mv = 240 + ((ev.clientX - r.left) / r.width * W - m.l) / (W - m.l - m.r) * 960;
      const near = mins.reduce((a, b) => (Math.abs(b - mv) < Math.abs(a - mv) ? b : a), mins[0]);
      cross.setAttribute('x1', x(near)); cross.setAttribute('x2', x(near)); cross.setAttribute('visibility', 'visible');
      tip.replaceChildren(el('div', { textContent: fx.hhmm(near) + ' ET' }), ...pts.filter((p) => p.minute === near).map((p) => {
        const e = el('div', { textContent: `${p.symbol} ${fx.px(p.close)}  ${fx.pct(p.pct)}` }); e.style.color = C.lineColors[p.symbol]; return e; }));
      tip.hidden = false; tip.style.left = Math.min(x(near) / W * box.clientWidth + 10, box.clientWidth - 160) + 'px'; tip.style.top = '8px';
    });
    svg.addEventListener('pointerleave', () => { tip.hidden = true; cross.setAttribute('visibility', 'hidden'); });
    box.replaceChildren(svg, tip);
  }

  // ---------- data ----------
  let busy = false, timer = null;
  async function refresh() {
    if (busy) return;
    if (!API.hasCredentials()) { $('error').hidden = false; $('error').textContent = 'Welcome! Tap ⚙ SETTINGS and paste your Alpaca API key ID and secret to load market data. Free paper-trading keys work: alpaca.markets → API Keys.'; openSettings(); return; }
    busy = true; $('btn-refresh').classList.add('spin');
    const s = API.settings(), g = C.groups;
    const eqSyms = [...new Set(Object.values(g).flat())];
    const job = async (k, fn) => { try { const v = await fn(); state.errors[k] = null; return v; } catch (e) { state.errors[k] = e.message; return undefined; } };
    const [snaps, over, clock, bars] = await Promise.all([
      job('eq', () => API.snapshots(eqSyms, s.feed)),
      job('overnight', () => API.snapshots(C.openSymbols, 'overnight')),
      job('clock', () => API.clock()),
      job('bars', () => API.bars(C.openSymbols, s.intradayFeed, 5)),
    ]);
    if (state.errors.overnight) state.errors.overnight = null; // optional: plan may not include the overnight feed
    if (clock) state.data.clock = clock;
    if (snaps) {
      const flat = K.flatten(snaps);
      state.data.flat = flat;
      state.data.board = K.board(flat);
      state.data.curve = K.curve(flat, C.treasuryBuckets);
    }
    if (over) state.data.overnight = K.flatten(over);
    if (state.data.flat && state.data.clock) state.data.openings = K.openings(state.data.flat, state.data.overnight || [], state.data.clock, C.openSymbols);
    if (bars) state.data.intraday = K.intraday(bars);
    state.updated = new Date();
    busy = false; $('btn-refresh').classList.remove('spin');
    render();
  }
  function schedule() {
    clearInterval(timer);
    const sec = +API.settings().refreshSec;
    if (sec > 0) timer = setInterval(() => { if (!document.hidden) refresh(); }, Math.max(15, sec) * 1000);
  }

  // ---------- settings ----------
  const dlg = $('settings'), form = $('settings-form');
  function openSettings() {
    const s = API.settings();
    ['keyId', 'secret', 'env', 'feed', 'intradayFeed', 'refreshSec', 'mode'].forEach((k) => { form.elements[k].value = s[k] ?? ''; });
    $('conn-note').textContent = API.proxyAvailable
      ? 'Local server detected' + (API.proxyHasKeys ? ' — it holds API keys, so keys here are optional.' : '.')
      : location.protocol === 'file:' ? 'Opened as a file: direct connection only. If data fails to load, run the local server (see README).' : 'No local server detected: direct connection.';
    if (!dlg.open) dlg.showModal();
  }
  dlg.addEventListener('close', () => {
    if (dlg.returnValue === 'clear') { const s = API.settings(); delete s.keyId; delete s.secret; API.save(s); return; }
    if (dlg.returnValue !== 'save') return;
    const s = API.settings();
    ['keyId', 'secret', 'env', 'feed', 'intradayFeed', 'mode'].forEach((k) => { s[k] = form.elements[k].value.trim(); });
    s.refreshSec = Math.max(0, +form.elements.refreshSec.value || 0);
    API.save(s); schedule(); refresh();
  });
  $('btn-settings').addEventListener('click', openSettings);
  $('btn-refresh').addEventListener('click', refresh);
  document.addEventListener('visibilitychange', () => { if (!document.hidden && state.updated && Date.now() - state.updated > 30000) refresh(); });
  let rt; window.addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(render, 150); });

  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) navigator.serviceWorker.register('sw.js').catch(() => {});

  render();
  API.detectProxy().then(() => { schedule(); refresh(); });
})();
