(() => {
  const C = window.MM_CONFIG, API = window.MM_API;
  const PROVIDERS = { snapshot: window.MM_SNAPSHOT };
  const $ = (id) => document.getElementById(id);
  const el = (tag, props, ...kids) => { const e = document.createElement(tag); if (props) Object.assign(e, props); e.append(...kids.filter((k) => k != null)); return e; };
  const SVGNS = 'http://www.w3.org/2000/svg';
  const svgEl = (tag, attrs, text) => { const e = document.createElementNS(SVGNS, tag); for (const k in attrs || {}) e.setAttribute(k, attrs[k]); if (text != null) e.textContent = text; return e; };

  // ---------- formatting ----------
  const bad = (v) => v == null || Number.isNaN(+v);
  const nfc = {};
  const nf = (d) => (nfc[d] = nfc[d] || new Intl.NumberFormat('en-US', { minimumFractionDigits: d, maximumFractionDigits: d }));
  const decs = (v, q) => (q && q.kind === 'yield' ? 3 : Math.abs(v) < 10 ? 4 : 2);
  const fx = {
    px: (v, q) => (bad(v) ? '—' : nf(decs(v, q)).format(v)),
    chg: (v, q) => (bad(v) ? '—' : (v > 0 ? '+' : '') + nf(q && q.kind === 'yield' ? 3 : Math.abs(v) < 1 && q && Math.abs(q.last) < 10 ? 4 : 2).format(v)),
    pct: (v) => (bad(v) ? '—' : (v > 0 ? '+' : '') + (+v).toFixed(2) + '%'),
    bp: (v) => (bad(v) ? '—' : (v > 0 ? '+' : '') + (+v).toFixed(1)),
    vol: (v) => { if (bad(v) || !v) return '—'; const a = Math.abs(v); return a >= 1e9 ? (v / 1e9).toFixed(2) + 'B' : a >= 1e6 ? (v / 1e6).toFixed(1) + 'M' : a >= 1e3 ? (v / 1e3).toFixed(1) + 'K' : String(v); },
    dir: (v) => (bad(v) || +v === 0 ? 'flat' : v > 0 ? 'up' : 'dn'),
    time: (t) => (t ? new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short', hour: 'numeric', minute: '2-digit' }).format(new Date(t)) : '—'),
    clock: (t) => new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: '2-digit' }).format(new Date(t)),
    date: (d) => (d ? new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric' }).format(new Date(d + 'T00:00:00Z')) : '—'),
    ago: (t) => { const m = Math.round((Date.now() - Date.parse(t)) / 60000); return m < 1 ? 'just now' : m < 60 ? m + ' min ago' : m < 1440 ? Math.round(m / 60) + ' h ago' : Math.round(m / 1440) + ' d ago'; },
  };
  const nice = (lo, hi, n) => {
    if (lo === hi) { lo -= 1; hi += 1; }
    const raw = (hi - lo) / n, mag = Math.pow(10, Math.floor(Math.log10(raw))), st = [1, 2, 2.5, 5, 10].map((x) => x * mag).find((x) => x >= raw);
    const a = Math.floor(lo / st) * st, b = Math.ceil(hi / st) * st, ticks = [];
    for (let v = a; v <= b + st / 2; v += st) ticks.push(Math.round(v * 1e6) / 1e6);
    return { lo: a, hi: b, ticks };
  };

  // ---------- state & helpers ----------
  const state = { model: null, error: null, loading: false };
  const qs = (m, list) => (list || []).map((s) => m.quotes[s]).filter(Boolean);

  // Tables are redrawn on every update; cells whose value changed flash green (up) or red (down).
  const prevCell = new Map();
  const numOf = (t) => { const v = parseFloat(String(t).replace(/[^0-9.\-]/g, '')); return Number.isFinite(v) ? v : null; };
  function fill(tbody, rows, cols, msg) {
    if (!rows || !rows.length) { tbody.replaceChildren(el('tr', null, el('td', { className: 'msg', colSpan: cols.length, textContent: msg || (state.loading ? 'Loading…' : 'No data.') }))); return; }
    tbody.replaceChildren(...rows.map((r, ri) => el('tr', null, ...cols.map((c, ci) => {
      const td = el('td');
      if (c.node) td.append(c.node(r)); else td.textContent = c.fmt ? c.fmt(r[c.f], r) : (r[c.f] ?? '—');
      const k = typeof c.cls === 'function' ? c.cls(r) : c.cls; if (k) td.className = k;
      if (tbody.id) {
        const key = tbody.id + '|' + (r.symbol || r.id || r.fut_symbol || r.display || ri) + '|' + ci, txt = td.textContent, was = prevCell.get(key);
        if (was !== undefined && was !== txt && txt !== '—' && was !== '—') {
          const a = numOf(was), b = numOf(txt);
          td.classList.add(a != null && b != null && b < a ? 'flash-dn' : 'flash-up');
        }
        prevCell.set(key, txt);
      }
      return td;
    }))));
  }
  const COL = {
    sym: { f: 'display', cls: 'sym' }, name: { f: 'name', cls: 'nm' },
    last: { f: 'last', fmt: (v, r) => fx.px(v, r) }, chg: { f: 'chg', fmt: (v, r) => fx.chg(v, r), cls: (r) => fx.dir(r.chg) },
    pct: { f: 'chg_pct', fmt: fx.pct, cls: (r) => fx.dir(r.chg_pct) },
    open: { f: 'open', fmt: (v, r) => fx.px(v, r) }, high: { f: 'high', fmt: (v, r) => fx.px(v, r) }, low: { f: 'low', fmt: (v, r) => fx.px(v, r) },
    vol: { f: 'volume', fmt: fx.vol }, time: { f: 'time', fmt: (v) => fx.time(v) },
    ext: { f: 'ext_chg_pct', fmt: (v, r) => (bad(v) ? '—' : fx.px(r.ext_last, r) + ' ' + fx.pct(v)), cls: (r) => fx.dir(r.ext_chg_pct) },
  };

  // ---------- render ----------
  function render(liveOnly) {
    const m = state.model, s = API.settings();
    const msgs = [state.error, ...((m && m.errors) || []).filter((e) => !/^(news |ff_|av_|bls_|fedwatch|narwhal)/.test(e)).slice(0, 3)].filter(Boolean);
    $('error').hidden = !msgs.length; $('error').textContent = msgs.join('\n');
    if (!m) { $('meta').textContent = PROVIDERS[s.provider].label; return; }
    const g = m.groups, clock = m.clock, live = clock && clock.is_open;

    if (clock) $('status').replaceChildren(el('span', { className: live ? 'open' : 'closed', textContent: live ? 'NYSE OPEN' : 'NYSE CLOSED' }),
      document.createTextNode(live ? ' closes ' + fx.time(clock.next_close) + ' ET' : ' opens ' + fx.time(clock.next_open) + ' ET'));
    const age = m.generated_at ? (Date.now() - Date.parse(m.generated_at)) / 60000 : 0;
    const stale = m.provider === 'snapshot' && age >= staleAfterMin();
    $('meta').replaceChildren(...[m.source + ' · ', el('span', { className: stale ? 'stale' : '', textContent: 'data ' + fx.ago(m.generated_at) }),
      stale ? el('button', { type: 'button', className: 'bb-stale', textContent: '⟳ PULL NOW', title: 'Data is older than the update schedule: pull new data now', onclick: () => pullNow(false) }) : null,
      ' · ' + (m.delay_note || '') + ' · Times ET'].filter((x) => x != null));

    // takeaway
    const o0 = (m.openings || [])[0];
    if (o0) $('takeaway').replaceChildren(`${o0.name} (${o0.display}) last session `, el('span', { className: fx.dir(o0.day_chg_pct), textContent: fx.pct(o0.day_chg_pct) }),
      ` to ${fx.px(o0.close)}; ${live ? 'opened ' : 'indicated open '}`, el('span', { className: fx.dir(o0.gap_pct), textContent: fx.pct(o0.gap_pct) }),
      ` (${live ? 'vs prior close' : o0.basis + (o0.as_of ? ', ' + fx.time(o0.as_of) + ' ET' : '')}).`);
    else $('takeaway').textContent = '—';

    // tape
    $('tape').replaceChildren(...qs(m, g.tape).map((q) => {
      const d = el('div', { className: 'bb-tick' }, el('b', { textContent: q.display }), fx.px(q.last, q) + ' ',
        el('span', { className: fx.dir(q.kind === 'yield' ? q.chg_bp : q.chg_pct), textContent: q.kind === 'yield' ? fx.bp(q.chg_bp) + 'bp' : fx.pct(q.chg_pct) }));
      const k = 'tape|' + q.symbol, was = prevCell.get(k);                 // flash the tick when its price moves
      if (was != null && q.last != null && was !== q.last) d.classList.add(q.last < was ? 'flash-dn' : 'flash-up');
      if (q.last != null) prevCell.set(k, q.last);
      return d;
    }));

    // open / close
    $('oc-mode').textContent = live ? 'OPENING GAP' : 'INDICATED OPEN';
    $('oc-sub').textContent = 'Cash indices · front-month index futures';
    $('oc-note').textContent = 'Indicated open = last cash close × (futures now ÷ futures at that 4pm close). Once the market opens: actual open vs prior close.';
    const ops = m.openings || [], max = Math.max(0.25, ...ops.map((r) => Math.abs(r.gap_pct || 0)));
    const bar = (r) => { const g2 = el('i', { className: 'gapbar' }), v = r.gap_pct || 0;
      g2.style.width = Math.round((Math.abs(v) / max) * 60) + 'px'; g2.style.background = v >= 0 ? '#3fe36b' : '#ff4d4d';
      const L = el('span'), R = el('span'); (v >= 0 ? R : L).append(g2); return el('span', { className: 'gapwrap' }, L, R); };
    fill($('oc-rows'), ops, [
      COL.sym, COL.name, { f: 'session_date', fmt: fx.date },
      { f: 'prev_close', fmt: (v) => fx.px(v) }, { f: 'open', fmt: (v) => fx.px(v) }, { f: 'high', fmt: (v) => fx.px(v) }, { f: 'low', fmt: (v) => fx.px(v) }, { f: 'close', fmt: (v) => fx.px(v) },
      { f: 'day_chg_pct', fmt: fx.pct, cls: (r) => fx.dir(r.day_chg_pct) },
      { f: 'fut_display', cls: 'l nm' }, { f: 'fut_last', fmt: (v, r) => fx.px(v) + (r.fut_time ? ' · ' + fx.time(r.fut_time) : ''), cls: 'nm' },
      { f: 'indicated', fmt: (v) => fx.px(v), cls: (r) => fx.dir(r.gap) }, { f: 'gap', fmt: (v) => fx.chg(v), cls: (r) => fx.dir(r.gap) },
      { f: 'gap_pct', fmt: fx.pct, cls: (r) => fx.dir(r.gap_pct) }, { node: bar, cls: 'l' },
      { f: 'basis', cls: 'l' }, { f: 'as_of', fmt: (v) => (v ? fx.time(v) : '—') },
    ]);

    // futures
    $('futures-panel').hidden = !(g.futures || []).length;
    const opBy = {}; (m.openings || []).forEach((r) => { if (r.fut_symbol) opBy[r.fut_symbol] = r; });
    $('fut-open-h').textContent = live ? 'Cash open' : 'Exp. cash open';
    const op = (r) => opBy[r.symbol] || {};
    fill($('fut-rows'), qs(m, g.futures), [COL.sym, COL.name, COL.last, COL.chg, COL.pct, COL.high, COL.low, COL.time,
      { node: (r) => op(r).display || '—', cls: 'sym' },
      { node: (r) => fx.px(op(r).ref_close) },
      { node: (r) => fx.px(op(r).indicated), cls: (r) => fx.dir(op(r).gap) + ' surp' },
      { node: (r) => fx.chg(op(r).gap), cls: (r) => fx.dir(op(r).gap) },
      { node: (r) => fx.pct(op(r).gap_pct), cls: (r) => fx.dir(op(r).gap_pct) }]);

    // tables
    $('idx-sub').textContent = 'Cash indices';
    fill($('idx-rows'), qs(m, g.indices), [COL.sym, COL.name, COL.last, COL.chg, COL.pct, COL.open, COL.high, COL.low, COL.ext, COL.vol]);
    fill($('mega-rows'), qs(m, g.megacaps), [COL.sym, COL.name, COL.last, COL.chg, COL.pct, COL.high, COL.low, COL.ext, COL.vol]);
    $('cmdty-sub').textContent = 'Front-month futures';
    fill($('cmdty-rows'), qs(m, g.commodities), [COL.sym, COL.name, COL.last, COL.chg, COL.pct, COL.high, COL.low]);

    // FX
    const fxq = qs(m, g.fx), dxy = fxq[0];
    $('fx-sub').textContent = 'ICE Dollar Index & spot FX';
    $('dxy-label').textContent = dxy ? dxy.name + ' (' + dxy.display + ')' : 'Dollar Index';
    $('dxy-last').textContent = dxy ? fx.px(dxy.last, dxy) : '—';
    $('dxy-chg').textContent = dxy ? fx.pct(dxy.chg_pct) : '—'; $('dxy-chg').className = dxy ? fx.dir(dxy.chg_pct) : '';
    const usd = (r) => (!r.chg_pct || !r.usd_up ? 0 : r.chg_pct * r.usd_up);
    fill($('fx-rows'), fxq, [COL.sym, COL.name, COL.last, COL.chg, COL.pct,
      { f: 'chg_pct', fmt: (v, r) => (usd(r) === 0 ? '—' : usd(r) > 0 ? 'USD stronger' : 'USD weaker'), cls: (r) => 'l ' + fx.dir(usd(r)) }]);

    // sectors heatmap
    const secs = qs(m, g.sectors).sort((a, b) => (b.chg_pct ?? -99) - (a.chg_pct ?? -99));
    const mix = (v) => { if (v == null) return '#222'; const t = Math.min(1, Math.abs(v) / 2), to = v >= 0 ? [15, 138, 53] : [179, 38, 30];
      return `rgb(${to.map((c) => Math.round(26 + (c - 26) * t)).join(',')})`; };
    $('sector-heat').replaceChildren(...secs.map((r) => { const d = el('div', { className: 'bb-cell' },
      el('span', { className: 's', textContent: r.display + ' ' + fx.pct(r.chg_pct) }), el('span', { className: 'n', textContent: r.name })); d.style.background = mix(r.chg_pct); return d; }));

    renderCurve(m);
    if (!liveOnly) renderFedwatch(m.fedwatch !== undefined ? m.fedwatch : (state.extras || {}).fedwatch);
    renderFairValue(m.fairvalue !== undefined ? m.fairvalue : (state.extras || {}).fairvalue, m);
    if (!liveOnly) renderEvents(m.calendar ? m : state.extras || {});
    renderCrypto(m);
    if (!liveOnly) renderCds(m);
    if (!liveOnly) renderMassiveEcon(m);
    if (!liveOnly) renderNarwhal(m);
    $('foot').textContent = 'Updated in app ' + (state.updated ? state.updated.toLocaleTimeString() : '—') + scheduleText() +
      (m.generated_at ? ' · data generated ' + new Date(m.generated_at).toLocaleString() : '');
    document.dispatchEvent(new CustomEvent('mm:model', { detail: m }));
    renderFeeds();
  }

  function renderCurve(m) {
    const cv = m.curve || {}, box = $('curve-chart'), head = $('curve-head');
    const off = cv.official, liveQ = qs(m, cv.live);
    $('curve-sub').textContent = off ? 'Official curve ' + fx.date(off.date) : 'Live yields';
    const sp = cv.spread_2s10s;
    $('curve-kpis').replaceChildren(
      el('div', null, el('span', { textContent: '2s10s (live)' }), el('b', null, sp ? fx.bp(sp.value) + ' bp ' : '—', sp ? el('span', { className: fx.dir(sp.chg_bp), textContent: '(' + fx.bp(sp.chg_bp) + ')' }) : null)),
      ...liveQ.filter((q) => q.symbol === '^TNX').map((q) => el('div', null, el('span', { textContent: 'US 10Y (live)' }), el('b', null, fx.px(q.last, q) + '% ', el('span', { className: fx.dir(q.chg_bp), textContent: fx.bp(q.chg_bp) + 'bp' })))));
    head.replaceChildren(el('tr', null, ...['Tenor', 'Name', 'Yield %', 'Chg (bp)', 'Prev', 'Time'].map((h, i) => el('th', { className: i === 1 ? 'l' : '', textContent: h }))));
    fill($('curve-rows'), liveQ, [COL.sym, COL.name, { f: 'last', fmt: (v, r) => fx.px(v, r) }, { f: 'chg_bp', fmt: fx.bp, cls: (r) => fx.dir(r.chg_bp) },
      { f: 'prev_close', fmt: (v, r) => fx.px(v, r) }, COL.time], 'Live yields unavailable.');
    $('curve-note').textContent = off ? `Curve: ${off.source}, close of ${fx.date(off.date)} vs ${fx.date(off.prev_date)} and ${fx.date(off.month_date)} (1 month). Live yields: Yahoo Finance (Cboe yield indices; 2Y from CBOT yield futures).` : 'Official curve unavailable in this snapshot.';
    const L = [{ k: 'y', c: '#ffa028', lab: off ? fx.date(off.date) : '', w: 2 }, { k: 'prev_y', c: '#33ccff', lab: off ? fx.date(off.prev_date) : '', w: 1.2, dash: '4,3' }, { k: 'month_y', c: '#666', lab: off ? fx.date(off.month_date) : '', w: 1.2 }];
    $('curve-legend').replaceChildren(...(off ? L : []).map((l) => el('li', null, Object.assign(el('i'), { style: `background:${l.c}` }), l.lab)));
    if (!off || !off.points.length) { box.textContent = '—'; return; }
    const pts = off.points, W = box.clientWidth || 400, H = 200, mg = { t: 10, r: 14, b: 22, l: 40 };
    const ys = pts.flatMap((p) => [p.y, p.prev_y, p.month_y]).filter((v) => v != null), sc = nice(Math.min(...ys) - 0.05, Math.max(...ys) + 0.05, 5);
    const xv = (yrs) => Math.sqrt(yrs), x0 = xv(pts[0].years), x1 = xv(pts[pts.length - 1].years);
    const x = (yrs) => mg.l + (xv(yrs) - x0) / (x1 - x0) * (W - mg.l - mg.r), y = (v) => mg.t + (sc.hi - v) / (sc.hi - sc.lo) * (H - mg.t - mg.b);
    const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, height: H, role: 'img', 'aria-label': 'U.S. Treasury yield curve by maturity' });
    sc.ticks.forEach((t) => { svg.append(svgEl('line', { x1: mg.l, x2: W - mg.r, y1: y(t), y2: y(t), stroke: '#222' })); svg.append(svgEl('text', { x: mg.l - 4, y: y(t) + 3, 'text-anchor': 'end' }, t.toFixed(2) + '%')); });
    const show = new Set(W < 420 ? ['1M', '1Y', '2Y', '5Y', '10Y', '30Y'] : ['1M', '6M', '1Y', '2Y', '3Y', '5Y', '7Y', '10Y', '20Y', '30Y']);
    pts.forEach((p) => show.has(p.tenor) && svg.append(svgEl('text', { x: x(p.years), y: H - 6, 'text-anchor': 'middle' }, p.tenor)));
    [...L].reverse().forEach((l) => { const ps = pts.filter((p) => p[l.k] != null);
      svg.append(svgEl('path', { fill: 'none', stroke: l.c, 'stroke-width': l.w, 'stroke-dasharray': l.dash || '', d: ps.map((p, i) => (i ? 'L' : 'M') + x(p.years).toFixed(1) + ',' + y(p[l.k]).toFixed(1)).join('') })); });
    pts.forEach((p) => svg.append(svgEl('circle', { cx: x(p.years), cy: y(p.y), r: 2.5, fill: '#ffa028' })));
    const tip = el('div', { className: 'bb-tip', hidden: true });
    svg.addEventListener('pointermove', (ev) => {
      const r = svg.getBoundingClientRect(), px = (ev.clientX - r.left) / r.width * W;
      const p = pts.reduce((a, b) => (Math.abs(x(b.years) - px) < Math.abs(x(a.years) - px) ? b : a));
      tip.replaceChildren(el('div', { textContent: p.tenor }), el('div', { textContent: `${fx.date(off.date)}: ${fx.px(p.y, { kind: 'yield' })}%` }),
        el('div', { textContent: `Δ1d: ${fx.bp((p.y - p.prev_y) * 100)}bp · Δ1m: ${fx.bp((p.y - p.month_y) * 100)}bp` }));
      tip.hidden = false; tip.style.left = Math.min(x(p.years) / W * box.clientWidth + 8, box.clientWidth - 190) + 'px'; tip.style.top = '6px';
    });
    svg.addEventListener('pointerleave', () => { tip.hidden = true; });
    box.replaceChildren(svg, tip);
  }


  function renderFairValue(fv, m) {
    const live = !!(fv && fv.cash_open);
    const cols = live
      ? ['Future', 'Name', 'Last', 'Chg', '%Chg', 'Cash index', 'Cash (live)', 'Premium', 'Fair value', 'Prem − FV', 'Expiry', 'Days', 'Div yld', 'Time']
      : ['Future', 'Name', 'Last', 'Chg', '%Chg', 'Cash index', 'Cash close', 'Premium', 'Fair value', 'Prem − FV', 'FV-implied open', 'Gap', 'Gap %', 'Expiry', 'Days', 'Div yld', 'Time'];
    $('ifv-head').replaceChildren(el('tr', null, ...cols.map((h, i) => el('th', { className: i === 1 ? 'l' : '', textContent: h }))));
    const pts = (v) => (bad(v) ? '—' : (v > 0 ? '+' : '') + nf(2).format(v));
    const spec = [{ f: 'fut_display', cls: 'sym' }, COL.name, { f: 'fut_last', fmt: (v) => fx.px(v) }, { f: 'fut_chg', fmt: (v) => fx.chg(v), cls: (r) => fx.dir(r.fut_chg) },
      { f: 'fut_chg_pct', fmt: fx.pct, cls: (r) => fx.dir(r.fut_chg_pct) }, { f: 'display', cls: 'sym' }, { f: 'cash', fmt: (v) => fx.px(v) },
      { f: 'premium', fmt: pts }, { f: 'fair_value', fmt: pts }, { f: 'prem_vs_fv', fmt: pts, cls: (r) => fx.dir(r.prem_vs_fv) + ' surp' }];
    if (!live) spec.push({ f: 'fv_open', fmt: (v) => fx.px(v), cls: (r) => fx.dir(r.fv_gap) + ' surp' }, { f: 'fv_gap', fmt: pts, cls: (r) => fx.dir(r.fv_gap) },
      { f: 'fv_gap_pct', fmt: fx.pct, cls: (r) => fx.dir(r.fv_gap_pct) });
    spec.push({ f: 'expiry', fmt: fx.date }, { f: 'days' }, { f: 'div_yield', fmt: (v) => (bad(v) ? '—' : (+v).toFixed(2) + '%') }, { f: 'fut_time', fmt: (v) => (v ? fx.time(v) : '—') });
    fill($('ifv-rows'), fv && fv.rows, spec, state.loading ? 'Loading…' : 'Fair value needs the free snapshot data source.');
    const vq = fv && fv.vix ? qs(m, fv.vix.symbols) : qs(m, ['^VIX'].concat((m.groups && m.groups.vol) || []));
    fill($('vix-rows'), vq, [COL.sym, COL.name, COL.last, COL.chg, COL.pct, COL.high, COL.low, COL.time], 'Volatility indices unavailable.');
    if (!fv) { $('ifv-sub').textContent = '—'; $('ifv-kpis').replaceChildren(); $('ifv-note').textContent = ''; return; }
    $('ifv-sub').textContent = live ? 'Cash market open · premium vs fair value' : 'Cash market closed · fair-value implied open';
    const es = fv.rows.find((r) => r.fut_symbol === 'ES=F') || fv.rows[0], vix = m.quotes['^VIX'], v = fv.vix || {};
    $('ifv-kpis').replaceChildren(
      es ? el('div', null, el('span', { textContent: live ? es.fut_display + ' premium vs fair value' : es.display + ' FV-implied open' }),
        el('b', null, live ? pts(es.prem_vs_fv) + ' pts' : fx.px(es.fv_open) + ' ', live ? null : el('span', { className: fx.dir(es.fv_gap), textContent: '(' + fx.pct(es.fv_gap_pct) + ')' }))) : null,
      vix ? el('div', null, el('span', { textContent: 'VIX' }), el('b', null, fx.px(vix.last) + ' ', el('span', { className: fx.dir(-(vix.chg || 0)), textContent: '(' + fx.chg(vix.chg) + ')' }))) : null,
      v.term_ratio ? el('div', null, el('span', { textContent: 'VIX / VIX3M term structure' }), el('b', { className: v.term_ratio > 1 ? 'dn' : 'up', textContent: v.term_ratio.toFixed(2) + ' · ' + v.term_state })) : null,
      el('div', null, el('span', { textContent: 'Financing rate' }), el('b', { textContent: (+fv.rate).toFixed(2) + '%' })));
    $('ifv-note').textContent = fv.method + ' Rate: ' + fv.rate_src + '. Dividend yields: SPY/QQQ/DIA/IWM trailing yields where available, otherwise estimates. Days are counted to the front contract’s expiry (3rd Friday of the quarter month). Indicative only.';
  }

  // ---------- fed funds futures / FOMC probabilities ----------
  const SURP = { above: ['▲ above forecast', 'up'], below: ['▼ below forecast', 'dn'], inline: ['= in line', 'flat'] };
  const rng = (p) => p.lo.toFixed(2) + '–' + p.hi.toFixed(2) + '%';
  const pc = (v) => (bad(v) ? '—' : (v * 100).toFixed(1) + '%');
  function renderFedwatch(fw) {
    const panel = $('fedwatch-panel');
    if (!fw || !fw.meetings || !fw.meetings.length) {
      $('fw-sub').textContent = state.loading ? 'Loading…' : 'Unavailable in this snapshot';
      $('fw-kpis').replaceChildren(); $('fw-next').textContent = '—'; $('fw-path').textContent = '—';
      fill($('fw-rows'), null, [1, 2, 3, 4, 5, 6, 7, 8], state.loading ? 'Loading…' : 'Fed funds futures data unavailable.'); $('fw-note').textContent = ''; return;
    }
    panel.hidden = false;
    const mt = fw.meetings, n0 = mt[0], top = (x) => x.probs.reduce((a, b) => (b.p > a.p ? b : a));
    $('fw-sub').textContent = 'Target range ' + fw.range[0].toFixed(2) + '–' + fw.range[1].toFixed(2) + '% · EFFR ' + fw.effr.toFixed(2) + '% (' + fx.date(fw.effr_date) + ')';
    const yearEnd = mt.filter((x) => x.date.slice(0, 4) === n0.date.slice(0, 4)).pop() || n0;
    $('fw-kpis').replaceChildren(
      el('div', null, el('span', { textContent: 'Next FOMC ' + fx.date(n0.date) }), el('b', { textContent: rng(top(n0)) + ' · ' + pc(top(n0).p) })),
      el('div', null, el('span', { textContent: 'P(cut) / P(hold) / P(hike) next' }), el('b', null, el('span', { className: 'dn', textContent: pc(n0.p_cut) }), ' / ', pc(n0.p_hold), ' / ', el('span', { className: 'up', textContent: pc(n0.p_hike) }))),
      el('div', null, el('span', { textContent: 'Implied after ' + fx.date(yearEnd.date) }), el('b', null, yearEnd.implied_rate.toFixed(2) + '% ', el('span', { className: fx.dir(yearEnd.chg_bp_vs_now), textContent: '(' + fx.bp(yearEnd.chg_bp_vs_now) + 'bp)' }))),
      el('div', null, el('span', { textContent: 'Implied after ' + fx.date(mt[mt.length - 1].date) }), el('b', null, mt[mt.length - 1].implied_rate.toFixed(2) + '% ', el('span', { className: fx.dir(mt[mt.length - 1].chg_bp_vs_now), textContent: '(' + fx.bp(mt[mt.length - 1].chg_bp_vs_now) + 'bp)' }))));
    // next-meeting probability bars by target range
    $('fw-next-title').textContent = 'Target-range probabilities · FOMC ' + fx.date(n0.date);
    const box = $('fw-next'), W = box.clientWidth || 420, H = 190, m = { t: 18, r: 8, b: 34, l: 34 };
    const bars = n0.probs.filter((p) => p.p >= 0.001), bw = (W - m.l - m.r) / Math.max(1, bars.length);
    const y = (v) => m.t + (1 - v) * (H - m.t - m.b);
    const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, height: H, role: 'img', 'aria-label': 'Probability of each fed funds target range after the next FOMC meeting' });
    [0, 0.25, 0.5, 0.75, 1].forEach((t) => { svg.append(svgEl('line', { x1: m.l, x2: W - m.r, y1: y(t), y2: y(t), stroke: '#222' })); svg.append(svgEl('text', { x: m.l - 4, y: y(t) + 3, 'text-anchor': 'end' }, t * 100 + '%')); });
    bars.forEach((p, i) => {
      const x = m.l + i * bw + bw * 0.15, w = bw * 0.7, c = p.steps < 0 ? '#ff4d4d' : p.steps > 0 ? '#3fe36b' : '#ffa028';
      svg.append(svgEl('rect', { x, width: w, y: y(p.p), height: y(0) - y(p.p), fill: c }));
      svg.append(svgEl('text', { x: x + w / 2, y: y(p.p) - 4, 'text-anchor': 'middle', fill: '#e8e8e8' }, pc(p.p)));
      svg.append(svgEl('text', { x: x + w / 2, y: H - 20, 'text-anchor': 'middle' }, p.lo.toFixed(2) + '–' + p.hi.toFixed(2)));
      svg.append(svgEl('text', { x: x + w / 2, y: H - 7, 'text-anchor': 'middle' }, p.steps === 0 ? 'hold' : (p.steps > 0 ? '+' : '') + p.steps * 25 + 'bp'));
    });
    box.replaceChildren(svg);
    // implied rate path
    const pb = $('fw-path'), W2 = pb.clientWidth || 420, H2 = 190, m2 = { t: 14, r: 12, b: 22, l: 44 };
    const pts = [{ date: null, r: fw.effr }, ...mt.map((x) => ({ date: x.date, r: x.implied_rate }))];
    const sc = nice(Math.min(...pts.map((p) => p.r), fw.range[0]) - 0.05, Math.max(...pts.map((p) => p.r), fw.range[1]) + 0.05, 5);
    const px = (i) => m2.l + i / Math.max(1, pts.length - 1) * (W2 - m2.l - m2.r), py = (v) => m2.t + (sc.hi - v) / (sc.hi - sc.lo) * (H2 - m2.t - m2.b);
    const s2 = svgEl('svg', { viewBox: `0 0 ${W2} ${H2}`, height: H2, role: 'img', 'aria-label': 'Market-implied fed funds rate after each upcoming FOMC meeting' });
    s2.append(svgEl('rect', { x: m2.l, width: W2 - m2.l - m2.r, y: py(fw.range[1]), height: py(fw.range[0]) - py(fw.range[1]), fill: '#1d1d1d' }));
    sc.ticks.forEach((t) => { s2.append(svgEl('line', { x1: m2.l, x2: W2 - m2.r, y1: py(t), y2: py(t), stroke: '#222' })); s2.append(svgEl('text', { x: m2.l - 4, y: py(t) + 3, 'text-anchor': 'end' }, t.toFixed(2))); });
    s2.append(svgEl('path', { fill: 'none', stroke: '#ffa028', 'stroke-width': 2, d: pts.map((p, i) => (i ? 'L' : 'M') + px(i).toFixed(1) + ',' + py(p.r).toFixed(1)).join('') }));
    const every = W2 < 420 ? 2 : 1;
    pts.forEach((p, i) => { s2.append(svgEl('circle', { cx: px(i), cy: py(p.r), r: 2.5, fill: '#ffa028' }));
      if (i % every === 0 || i === pts.length - 1) s2.append(svgEl('text', { x: px(i), y: H2 - 6, 'text-anchor': i === 0 ? 'start' : i === pts.length - 1 ? 'end' : 'middle' }, p.date ? fx.date(p.date).replace(/^\w+, /, '') : 'Now'));
      if (i) s2.append(svgEl('text', { x: px(i), y: py(p.r) - 6, 'text-anchor': 'middle', fill: '#e8e8e8' }, p.r.toFixed(2))); });
    pb.replaceChildren(s2);
    fill($('fw-rows'), mt, [{ f: 'date', fmt: fx.date, cls: 'l sym' }, { f: 'implied_rate', fmt: (v) => v.toFixed(3) + '%' },
      { f: 'chg_bp_vs_now', fmt: fx.bp, cls: (r) => fx.dir(r.chg_bp_vs_now) }, { f: 'move_bp', fmt: fx.bp, cls: (r) => fx.dir(r.move_bp) },
      { f: 'p_cut', fmt: pc, cls: (r) => (r.p_cut > 0.5 ? 'dn' : '') }, { f: 'p_hold', fmt: pc, cls: (r) => (r.p_hold > 0.5 ? 'surp' : '') }, { f: 'p_hike', fmt: pc, cls: (r) => (r.p_hike > 0.5 ? 'up' : '') },
      { node: (r) => { const t = top(r); return rng(t) + ' (' + pc(t.p) + ')'; }, cls: 'l' }]);
    $('fw-note').textContent = fw.method + ' Sources: ' + fw.source + '.';
  }

  // ---------- calendar, indicators, news ----------
  const PREF = 'mm.view.v1';
  const view = () => Object.assign({ country: 'USD', impact: 'hm', earnings: true, holidays: true, source: '' }, JSON.parse(localStorage.getItem(PREF) || '{}'));
  const setView = (k, v) => { localStorage.setItem(PREF, JSON.stringify(Object.assign(view(), { [k]: v }))); render(); };
  const MAJOR = new Set(['USD', 'EUR', 'GBP', 'JPY', 'CNY', 'CAD']);
  const etDay = (t) => new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short', month: 'short', day: 'numeric' }).format(new Date(t));
  const etTime = (t) => new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: '2-digit' }).format(new Date(t));
  const KEYS_AT = '⚙ SETTINGS → KEYS & LOGINS';
  // The status of a feed: from this browser's own jobs where they run it, else from the snapshot build.
  const feedOf = (m, id) => [((state.server || {}).web && state.server.feeds) || [], (m && m.feeds) || (state.extras || {}).feeds || []].map((l) => l.find((f) => f.id === id)).find(Boolean);
  const needKey = (m, ids, who) => {
    const fs = ids.map((id) => feedOf(m, id)).filter(Boolean), f = fs.find((x) => x.ok === false) || fs[0];
    return !f ? 'Not available yet: waiting for the first data.' : f.ok === null ? `Needs your ${who} key: save it in ${KEYS_AT}.` : 'Not available yet: ' + f.detail;
  };
  const safeUrl = (u) => (/^https?:\/\//i.test(u || '') ? u : null);

  function renderEvents(m) {
    const v = view();
    $('cal-country').value = v.country; $('cal-impact').value = v.impact; $('cal-earnings').checked = v.earnings; $('cal-holidays').checked = v.holidays;
    const cal = m.calendar;
    if (!cal) { fill($('cal-rows'), null, [1, 2, 3, 4, 5, 6, 7, 8], state.loading ? 'Loading…' : 'Calendar unavailable (it comes with the free snapshot).'); }
    else {
      const ok = (e) => {
        if (e.kind === 'earnings' || e.kind === 'corporate') return v.earnings;
        if (e.kind === 'holiday') return v.holidays;
        if (v.country === 'USD' && e.country !== 'USD') return false;
        if (v.country === 'major' && !MAJOR.has(e.country)) return false;
        if (v.impact === 'h') return e.impact === 'High';
        if (v.impact === 'hm') return e.impact === 'High' || e.impact === 'Medium';
        return true;
      };
      const evs = cal.events.filter(ok), now = Date.now();
      const nextIdx = evs.findIndex((e) => Date.parse(e.time) >= now);
      const tb = $('cal-rows'); tb.replaceChildren();
      if (!evs.length) tb.append(el('tr', null, el('td', { className: 'msg', colSpan: 8, textContent: 'No events match these filters.' })));
      let day = null;
      evs.forEach((e, i) => {
        const d = etDay(e.time);
        if (d !== day) { day = d; tb.append(el('tr', { className: 'day' }, el('td', { colSpan: 8, textContent: d.toUpperCase() }))); }
        const tr = el('tr', { className: i < nextIdx || nextIdx === -1 ? 'past' : i === nextIdx ? 'next' : '' },
          el('td', { className: 'l', textContent: e.all_day ? (e.kind === 'earnings' ? 'TBA' : e.kind === 'corporate' ? '—' : 'All day') : etTime(e.time) }),
          el('td', { className: 'l sym', textContent: e.country || '' }),
          el('td', { className: 'ev', textContent: e.title }),
          el('td', { className: 'l' }, el('span', { className: 'imp ' + String(e.impact || '').replace(/\s/g, '-'), textContent: e.impact || '' })),
          el('td', { className: e.surprise ? 'surp ' + SURP[e.surprise][1] : '', textContent: e.actual || '—' }), el('td', { textContent: e.forecast || '—' }),
          el('td', { className: 'l ' + (e.surprise ? SURP[e.surprise][1] : 'dim') , textContent: e.surprise ? SURP[e.surprise][0] : e.actual ? 'no forecast' : '' }),
          el('td', { textContent: e.previous || '—' }));
        tb.append(tr);
      });
      $('cal-sub').textContent = `${etDay(cal.from)} → ${etDay(cal.to)} · Times ET · ${evs.length} events`;
      $('cal-note').textContent = cal.note + (cal.events.some((e) => e.kind === 'earnings') || (m.av && m.av.key_present) ? '' : ' Earnings dates need a Finnhub key: ' + KEYS_AT + '.');
    }
    // indicators
    const ind = m.indicators;
    fill($('ind-rows'), ind && ind.items, [{ f: 'name', cls: 'l' },
      { f: 'value', fmt: (x, r) => (r.unit === 'K' ? (x > 0 ? '+' : '') + Math.round(x) + 'K' : x.toFixed(2) + r.unit) },
      { f: 'prev', fmt: (x, r) => (x == null ? '—' : r.unit === 'K' ? (x > 0 ? '+' : '') + Math.round(x) + 'K' : x.toFixed(2) + r.unit), cls: 'nm' },
      { f: 'date', fmt: (x) => (x ? x.slice(0, 7) : '—') }, { f: 'note', cls: 'l nm' }],
      needKey(m, ['massive_economy', 'av_indicators'], 'Massive or Alpha Vantage'));
    $('ind-note').textContent = ind && ind.saved ? `${ind.source}. Fetched ${fx.ago(ind.saved)}; refreshed daily.` : '';
    // news
    const news = m.news || [];
    const srcs = [...new Set(news.map((n) => n.source).filter(Boolean))].sort();
    const sel = $('news-source');
    if (sel.options.length - 1 !== srcs.length || srcs.some((s, i) => sel.options[i + 1].value !== s))
      sel.replaceChildren(new Option('All sources', ''), ...srcs.map((s) => new Option(s, s)));
    sel.value = srcs.includes(v.source) ? v.source : '';
    const shown = news.filter((n) => !sel.value || n.source === sel.value).slice(0, 80);
    $('news-sub').textContent = news.length ? `${news.length} headlines · ${srcs.length} sources` : '';
    const ul = $('news-list');
    if (!shown.length) { ul.replaceChildren(el('li', { className: 'msg', textContent: state.loading ? 'Loading…' : 'No headlines available.' })); return; }
    ul.replaceChildren(...shown.map((n) => {
      const url = safeUrl(n.url);
      const title = url ? el('a', { href: url, target: '_blank', rel: 'noopener noreferrer', textContent: n.title }) : el('span', { textContent: n.title });
      const sent = n.sentiment ? el('span', { className: 'sent ' + (/bullish/i.test(n.sentiment) ? 'up' : /bearish/i.test(n.sentiment) ? 'dn' : 'flat'), textContent: n.sentiment }) : null;
      return el('li', null, el('span', { className: 'm' }, el('b', { textContent: n.source || '' }), ' · ' + (n.time ? fx.ago(n.time) + ' · ' + fx.time(n.time) + ' ET' : ''), sent),
        title, n.summary ? el('span', { className: 'sum', textContent: n.summary }) : null);
    }));
  }
  [['cal-country', 'country'], ['cal-impact', 'impact'], ['news-source', 'source']].forEach(([id, k]) => $(id).addEventListener('change', (e) => setView(k, e.target.value)));
  [['cal-earnings', 'earnings'], ['cal-holidays', 'holidays']].forEach(([id, k]) => $(id).addEventListener('change', (e) => setView(k, e.target.checked)));

  // ---------- data ----------
  let busy = false, again = false, timer = null;
  const newer = (a, b) => !a || !b || !a.generated_at || !b.generated_at || Date.parse(b.generated_at) >= Date.parse(a.generated_at);
  async function refresh() {
    if (busy) { again = true; return; }            // a click during a load runs one more load right after it
    const s = API.settings(), P = PROVIDERS[s.provider] || PROVIDERS.snapshot;
    busy = true; state.loading = true; $('btn-refresh').classList.add('spin');
    try {
      const [mdl, extras, , sd] = await Promise.all([P.load(), P === PROVIDERS.snapshot ? null : PROVIDERS.snapshot.load().catch(() => null), loadCrypto(), loadServerData()]);
      // never replace newer data with an older copy (e.g. a CDN edge that hasn't caught up yet)
      if (P !== PROVIDERS.snapshot || newer(state.model && state.model.provider === 'snapshot' ? state.model : null, mdl)) state.model = mdl;
      if (!extras || newer(state.extras, extras)) state.extras = extras || state.extras;
      if (sd) state.server = sd;
      applyServerData(state.model, state.server); applyServerData(state.extras, state.server);
      applyLiveTo(state.model); applyLiveTo(state.extras); if (state.model) deriveLive(state.model);
      state.error = null; state.updated = new Date();
    }
    catch (e) { state.error = e.message; if (e.needsKeys) openSettings(); }
    busy = false; state.loading = false; $('btn-refresh').classList.remove('spin');
    render();
    if (again) { again = false; refresh(); }
  }

  // ---------- local server data refresh (news, calendar actuals, FedWatch, Treasury curve, Massive, Eulerpool) ----------
  // The local LAN server (server/local.mjs) keeps these fresh every few minutes. On the website the snapshot builds supply the
  // feeds that need no key, and js/webfeeds.js the ones that do, with the keys saved in this browser.
  const serverBase = () => (API.proxyAvailable && API.proxyCanData ? new URL('proxy', location.href).href : '');
  async function loadServerData() {
    const b = serverBase();
    if (!b) return MM_WEBFEEDS.report();
    try {
      const r = await fetch(b + '/data', { cache: 'no-store' });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j.sections) throw new Error(j.error || 'HTTP ' + r.status);
      return j;
    } catch (e) { return { error: e.message, sections: {}, feeds: [], generated_at: new Date().toISOString() }; }
  }
  const numv = (v) => { if (!v) return null; const m = String(v).replace(/,/g, '').match(/-?\d+(?:\.\d+)?/); if (!m) return null;
    return +m[0] * ({ K: 1e3, M: 1e6, B: 1e9, T: 1e12 }[String(v).trim().slice(-1).toUpperCase()] || 1); };
  function addSurprise(e) {
    const a = numv(e.actual), f = numv(e.forecast);
    if (a == null || f == null) return;
    e.surprise = a > f ? 'above' : a < f ? 'below' : 'inline';
    const p = numv(e.previous);
    if (p != null) e.vs_prev = a > p ? 'up' : a < p ? 'down' : 'flat';
  }
  // Released US figures the calendar has no actual for: from the official series, when its latest value is the one that release reports.
  const ACTUALS = [[/^(?:cpi y\/y|consumer price index \(yoy\)|cpi \(yoy\))/i, 'CPI inflation (YoY)', (v) => v.toFixed(1) + '%', 55], [/^unemployment rate/i, 'Unemployment rate', (v) => v.toFixed(1) + '%', 55],
    [/non-?farm (?:employment change|payrolls)$|^nonfarm payrolls/i, 'Nonfarm payrolls (change)', (v) => v.toFixed(0) + 'K', 55],
    [/^(?:advance |prelim |final )?gdp q\/q|^gdp \(qoq\)|^gdp growth rate/i, 'Real GDP (QoQ, annualized)', (v) => v.toFixed(1) + '%', 190]];
  function fillActuals(events, items) {
    events.forEach((e) => {
      const t = Date.parse(e.time);
      if (e.country !== 'USD' || e.actual || !(t <= Date.now())) return;
      const a = ACTUALS.find((x) => x[0].test(e.title)), it = a && items.find((i) => i.name === a[1]);
      const days = it ? (t - Date.parse(it.date + 'T00:00:00Z')) / 864e5 : 0;
      if (days >= 1 && days < a[3] + 1) { e.actual = a[2](it.value); addSurprise(e); }
    });
  }
  const etYmd = (t) => new Date(t).toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
  function applyServerData(m, w) {
    if (!m || !w || !w.sections || m.provider !== 'snapshot') return;
    const S = w.sections, snapT = Date.parse(m.generated_at) || 0, newer = (x, have) => x && x.data && (!have || Date.parse(x.at) > snapT);   // fills what the snapshot lacks, whatever its age
    if (S.news && S.news.data) {                         // merge: a feed the server can't reach still shows the build's headlines
      const seen = new Set(), keep = [];
      for (const n of [...S.news.data, ...(m.news || [])]) {
        const k = (n.title || '').toLowerCase().replace(/\W+/g, '').slice(0, 80);
        if (k && !seen.has(k)) { seen.add(k); keep.push(n); }
      }
      m.news = keep.sort((a, b) => (b.time || '').localeCompare(a.time || '')).slice(0, 120);
    }
    if (newer(S.fedwatch, m.fedwatch)) m.fedwatch = S.fedwatch.data;
    if (S.treasury && S.treasury.data && m.curve && (!m.curve.official || S.treasury.data.date >= m.curve.official.date)) m.curve.official = S.treasury.data;
    if (newer(S.massive_economy, m.massive_economy)) m.massive_economy = S.massive_economy.data;
    if (newer(S.indicators, m.indicators && (m.indicators.items || []).length)) m.indicators = S.indicators.data;
    if (newer(S.cds, m.cds)) m.cds = S.cds.data;
    const cal = m.calendar;
    if (S.earnings && S.earnings.data && cal && cal.events) {
      cal.events = cal.events.filter((e) => e.kind !== 'earnings');
      S.earnings.data.forEach((x) => { const t = Date.parse(x.time); if (t >= Date.parse(cal.from) && t <= Date.parse(cal.to)) { const e = Object.assign({}, x); addSurprise(e); cal.events.push(e); } });
      cal.events.sort((a, b) => Date.parse(a.time) - Date.parse(b.time));
    }
    if (S.ff && S.ff.data && cal && cal.events) {         // Forex Factory: actuals as released, and next week once it starts
      const key = (e, t) => e.title + '|' + e.country + '|' + t;
      const idx = new Map(cal.events.filter((e) => e.source === 'Forex Factory').map((e) => [key(e, Date.parse(e.time)), e]));
      const lo = Date.parse(cal.from), hi = Date.parse(cal.to), days = new Set(), added = [];
      for (const x of S.ff.data) {
        const t = Date.parse(x.time);
        if (!Number.isFinite(t)) continue;
        days.add(etYmd(t));
        const e = idx.get(key(x, t));
        if (e) { ['actual', 'forecast', 'previous'].forEach((k) => { if (x[k]) e[k] = x[k]; }); addSurprise(e); }
        else if (t >= lo && t <= hi) added.push({ time: new Date(t).toISOString(), country: x.country, title: x.title, impact: x.impact, forecast: x.forecast,
          previous: x.previous, actual: x.actual, kind: 'econ', source: 'Forex Factory' });
      }
      if (added.length) {
        cal.events = cal.events.filter((e) => !(e.kind === 'econ' && e.source !== 'Forex Factory' && days.has(etYmd(Date.parse(e.time)))));
        added.forEach(addSurprise); cal.events.push(...added); cal.events.sort((a, b) => Date.parse(a.time) - Date.parse(b.time));
      }
    }
    if (cal && cal.events && m.indicators) fillActuals(cal.events, m.indicators.items || []);
  }

  // Keyed feeds on the website: run what is due, and draw each result as it arrives.
  const runWebFeeds = () => MM_WEBFEEDS.run(async () => {
    const w = await MM_WEBFEEDS.report();
    if (!w || !w.sections) return;
    state.server = w; applyServerData(state.model, w); applyServerData(state.extras, w); render();
  });
  setInterval(runWebFeeds, 60000);

  // ---------- auto-refresh schedule ----------
  // Default: every 5 min while index futures trade (Sun 5pm to Fri 5pm New York), every 30 min otherwise.
  const etParts = (d) => Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short', hour: 'numeric', hourCycle: 'h23' })
    .formatToParts(d).map((p) => [p.type, p.value]));
  const futuresWeek = (d = new Date()) => { const p = etParts(d), h = +p.hour, wd = p.weekday;
    return (wd === 'Sun' && h >= 17) || ['Mon', 'Tue', 'Wed', 'Thu'].includes(wd) || (wd === 'Fri' && h < 17); };
  function intervalSec() {
    const s = API.settings();
    if (s.refreshMode === 'off') return 0;
    if (s.refreshMode === 'fixed') return Math.max(15, +s.refreshSec || 300);
    return API.proxyCanData ? (futuresWeek() ? 60 : 300) : futuresWeek() ? 300 : 1800;   // local server: everything is on this network
  }
  const fmtEvery = (sec) => (sec % 60 === 0 ? sec / 60 + ' min' : sec + ' s');
  function scheduleText() {
    const s = API.settings(), sec = intervalSec();
    if (!sec) return ' · auto-refresh off';
    return ' · auto-refresh every ' + fmtEvery(sec) + (s.refreshMode === 'fixed' ? '' : futuresWeek() ? ' (futures trading week)' : ' (weekend schedule)');
  }
  function schedule() {
    clearTimeout(timer);
    const sec = intervalSec();
    if (sec > 0) timer = setTimeout(async () => { if (!document.hidden) { await refresh(); pullNow(true); } schedule(); }, sec * 1000);
  }

  // ---------- REFRESH button: pull new data now ----------
  let pullTimer = null;
  const pullMsg = (t, err) => { const e = $('pull-status'); e.hidden = !t; e.textContent = t || ''; e.classList.toggle('err', !!err); };
  function githubRepo() {
    const m = location.hostname.match(/^([^.]+)\.github\.io$/), seg = location.pathname.split('/').filter(Boolean)[0];
    return m && seg ? m[1] + '/' + seg : C.github.repo;
  }
  const dataAgeMin = () => { const g = state.model && state.model.generated_at; return g ? (Date.now() - Date.parse(g)) / 60000 : Infinity; };
  const staleAfterMin = () => 400;    // GitHub builds a few times a day (longest gap 6 h)
  let lastDispatch = +localStorage.getItem('mm.lastPull') || 0;

  async function pullNow(auto) {
    const s = API.settings();
    if (!auto) await refresh();                        // newest published data + live crypto right away
    if (pullTimer) return;  // a pull is already in progress
    if (API.proxyAvailable && API.proxyCanPull) {
      if (auto && dataAgeMin() < staleAfterMin()) return;
      pullMsg('Pulling fresh data on this computer…');
      pullTimer = true;
      try {
        const r = await fetch('proxy/pull', { method: 'POST' }), j = await r.json().catch(() => ({}));
        if (!r.ok || !j.ok) throw new Error(j.message || 'HTTP ' + r.status);
        pullMsg(''); await refresh();
      } catch (e) { pullMsg('Local data pull failed: ' + e.message, true); setTimeout(() => pullMsg(''), 15000); }
      pullTimer = null;
      return;
    }
    if (dataAgeMin() < 2) return;                      // just built: nothing newer exists yet
    if (auto && dataAgeMin() < staleAfterMin()) return;
    if (!s.ghToken) {
      if (!auto && dataAgeMin() >= staleAfterMin()) {
        pullMsg(`This is the newest data published (${Math.round(dataAgeMin())} min old): GitHub started its scheduled update late. Add a GitHub token in ⚙ SETTINGS → KEYS & LOGINS so REFRESH can pull new data immediately.`, true);
        setTimeout(() => pullMsg(''), 15000);
      }
      return;
    }
    if (auto && Date.now() - lastDispatch < 6 * 60000) return;   // don't pile up builds
    try {
      const r = await fetch(`https://api.github.com/repos/${githubRepo()}/actions/workflows/${C.github.workflow}/dispatches`, {
        method: 'POST', headers: { Authorization: 'Bearer ' + s.ghToken, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' },
        body: JSON.stringify({ ref: C.github.ref }) });
      if (r.status !== 204) { const j = await r.json().catch(() => ({})); throw new Error((j.message || 'HTTP ' + r.status) + (r.status === 401 || r.status === 403 || r.status === 404 ? ' — check the token has Actions: Read and write on this repository' : '')); }
    } catch (e) { pullMsg('Could not start a data pull: ' + e.message, true); setTimeout(() => pullMsg(''), 20000); return; }
    lastDispatch = Date.now(); localStorage.setItem('mm.lastPull', String(lastDispatch));
    const before = state.model && state.model.generated_at, t0 = Date.now();
    const tick = () => { const sec = Math.round((Date.now() - t0) / 1000);
      pullMsg(`Building fresh data on GitHub… ${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`); };
    tick();
    let n = 0;
    pullTimer = setInterval(async () => {
      tick();
      if (++n % 15 === 0) await refresh();             // check for the new snapshot every 15 s
      const g = state.model && state.model.generated_at;
      if (g && (!before || Date.parse(g) > Date.parse(before)) && Date.parse(g) > t0 - 60000) {
        clearInterval(pullTimer); pullTimer = null; pullMsg('Fresh data loaded ✓'); setTimeout(() => pullMsg(''), 6000);
      } else if (Date.now() - t0 > 10 * 60000) {
        clearInterval(pullTimer); pullTimer = null; pullMsg('No new snapshot after 10 min — see the Actions tab on GitHub.', true); setTimeout(() => pullMsg(''), 20000);
      }
    }, 1000);
  }

  // ---------- credit windows (snapshot: Eulerpool) ----------
  function trendSvg(pts) {
    const v = (pts || []).map((p) => p[1]).filter((x) => x != null);
    if (v.length < 2) return '—';
    const W = 120, H = 22, lo = Math.min(...v), hi = Math.max(...v), up = v[v.length - 1] >= v[0];
    const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, width: W, height: H, class: 'bb-spark', role: 'img', 'aria-label': 'CDS spread trend, ' + (up ? 'widening' : 'tightening') });
    svg.append(svgEl('path', { fill: 'none', stroke: up ? '#ff4d4d' : '#3fe36b', 'stroke-width': 1.2,   // wider spread = more risk = red
      d: v.map((x, i) => (i ? 'L' : 'M') + (i / (v.length - 1) * W).toFixed(1) + ',' + (H - 2 - (x - lo) / ((hi - lo) || 1) * (H - 4)).toFixed(1)).join('') }));
    return svg;
  }
  function renderCds(m) {
    const c = m.cds !== undefined ? m.cds : (state.extras || {}).cds;
    const risk = (v) => (bad(v) || +v === 0 ? 'flat' : v > 0 ? 'dn' : 'up');            // widening is bad news
    const bpv = (v) => (bad(v) ? '—' : (+v).toFixed(1));
    const why = state.loading ? 'Loading…' : needKey(m, ['eulerpool'], 'Eulerpool');
    const day = (v) => (v ? (/T/.test(v) ? fx.time(v) + ' ET' : fx.date(String(v).slice(0, 10))) : '—');
    // sovereign: Eulerpool country risk
    const sov = c && c.sovereign, epSov = c && c.sovereign_source;
    const crpBasis = c && c.sovereign_basis === 'country_risk_premium';
    $('scds-vh').textContent = crpBasis ? 'Country risk prem. (bp)' : 'Default spread (bp)';
    $('scds-xh').textContent = crpBasis ? 'Equity risk prem. (%)' : 'Country risk prem. (bp)';
    if (epSov) {
      fill($('scds-rows'), sov, [{ f: 'name', cls: 'l sym' }, { f: 'rating', cls: 'l' }, { f: 'value_bp', fmt: (v, r) => (bad(v) ? r.missing || '—' : bpv(v)), cls: 'surp' },
        { f: 'chg_1w_bp', fmt: fx.bp, cls: (r) => risk(r.chg_1w_bp) }, { f: 'chg_1m_bp', fmt: fx.bp, cls: (r) => risk(r.chg_1m_bp) },
        crpBasis ? { f: 'erp_pct', fmt: (v) => (bad(v) ? '—' : (+v).toFixed(2) + '%') } : { f: 'crp_bp', fmt: bpv },
        { node: (r) => trendSvg(r.trend), cls: 'l' }, { f: 'as_of', fmt: day }]);
      $('scds-sub').textContent = 'Eulerpool country risk';
      $('scds-note').textContent = (crpBasis
        ? 'Country risk premium = the sovereign default spread for the country\'s rating, scaled up for equity-market risk (Damodaran method, updated weekly); 0 for Aaa countries. Equity risk premium = mature-market premium + country risk premium. Eulerpool does not publish the raw default spread.'
        : 'Default spread = the extra yield a country pays for its credit risk, set from its rating (Damodaran method, updated weekly). Country risk premium = default spread scaled for equity risk.') +
        ' Red = widening, green = tightening.';
    } else {
      fill($('scds-rows'), null, [1, 2, 3, 4, 5, 6, 7, 8], why);
      $('scds-sub').textContent = '—'; $('scds-note').textContent = '';
    }
    // corporate: credit spread indices, default probabilities, single-name CDS
    fill($('cspr-rows'), c && c.spreads, [{ f: 'name', cls: 'l sym' }, { f: 'value_bp', fmt: bpv, cls: 'surp' }, { f: 'chg_bp', fmt: fx.bp, cls: (r) => risk(r.chg_bp) },
      { f: 'chg_1w_bp', fmt: fx.bp, cls: (r) => risk(r.chg_1w_bp) }, { f: 'chg_1m_bp', fmt: fx.bp, cls: (r) => risk(r.chg_1m_bp) }, { node: (r) => trendSvg(r.trend), cls: 'l' }, { f: 'as_of', fmt: day }],
      why);
    const dp = c && c.default_probabilities, rows = (dp && dp.rows) || [];
    const hz = [...new Set(rows.flatMap((r) => Object.keys(r.horizons || {})))].sort((a, b) => parseInt(a) - parseInt(b));
    $('cpd-head').replaceChildren(el('tr', null, el('th', { className: 'l', textContent: 'Credit bucket' }), el('th', { textContent: 'Spread (bp)' }),
      ...hz.map((h) => el('th', { textContent: h + ' default prob.' }))));
    fill($('cpd-rows'), rows, [{ f: 'bucket', cls: 'l sym' }, { f: 'spread_bp', fmt: bpv }, ...hz.map((h) => ({ f: 'horizons', fmt: (o) => (o && o[h] != null ? o[h].toFixed(2) + '%' : '—'), cls: 'surp' }))],
      why);
    $('cpd-title').textContent = 'Implied default probabilities' + (dp ? ` · cumulative, ${Math.round((dp.recovery || 0.4) * 100)}% recovery` : '');
    $('ccds-sub').textContent = c && c.spreads && c.spreads.length ? 'Eulerpool' : '—';
    $('ccds-note').textContent = 'Credit spreads = extra yield on corporate bonds over Treasuries (ICE BofA option-adjusted spreads and Moody\'s Baa/Aaa, via FRED). ' +
      'Default probabilities are implied from those spreads with a constant hazard rate: P(default by t) = 1 − exp(−spread ÷ (1 − recovery) × t). ' +
      'Red = widening (more credit risk), green = tightening.';
  }

  // ---------- funding conditions + full economy (Massive /fed/v1) ----------
  function renderMassiveEcon(m) {
    const x = m.massive_economy !== undefined ? m.massive_economy : (state.extras || {}).massive_economy;
    const why = state.loading ? 'Loading…' : needKey(m, ['massive_economy'], 'Massive');
    const per = (d) => (!d ? '—' : /-01$/.test(d) ? d.slice(0, 7) : fx.date ? fx.date(d) : d);
    const f = x && x.funding;
    // funding
    if (!f || !f.rows || !f.rows.length) {
      $('fund-kpis').replaceChildren(); $('fund-sub').textContent = '—'; $('fund-note').textContent = '';
      fill($('fund-rows'), null, [1, 2, 3, 4, 5, 6, 7, 8, 9], why);
    } else {
      const v = Object.fromEntries(f.rows.map((r) => [r.id, r])), sp = f.spreads || {};
      const k = (label, val, extra) => el('div', null, el('span', { textContent: label }), el('b', null, val, extra || ''));
      const sbp = (b) => (b == null ? '—' : (b > 0 ? '+' : '') + b.toFixed(0) + 'bp');
      $('fund-kpis').replaceChildren(
        k('Fed funds target', f.range ? f.range[0].toFixed(2) + '–' + f.range[1].toFixed(2) + '%' : '—'),
        k('EFFR', v.effective_fed_funds_rate ? v.effective_fed_funds_rate.value.toFixed(2) + '%' : '—'),
        k('SOFR', v.secured_overnight_financing_rate ? v.secured_overnight_financing_rate.value.toFixed(2) + '%' : '—'),
        k('SOFR − IORB', el('span', { className: sp.sofr_iorb > 0 ? 'dn' : 'flat', textContent: sbp(sp.sofr_iorb) })),
        k('Last policy move', f.last_move ? (f.last_move.bp > 0 ? '+' : '') + f.last_move.bp + 'bp ' : '—', f.last_move ? el('span', { className: 'nm', textContent: '(' + fx.date(f.last_move.date) + ')' }) : null));
      const rate = (r) => r.kind === 'rate';
      const val = (n, r) => (n == null ? '—' : rate(r) ? n.toFixed(2) + '%' : '$' + n.toFixed(n < 10 ? 3 : 1) + 'bn');
      const ch = (n, r) => (n == null ? '—' : rate(r) ? fx.bp(n) : (n > 0 ? '+' : '') + n.toFixed(Math.abs(n) < 10 ? 2 : 0));
      const dir = (n) => (n == null || n === 0 ? 'flat' : n > 0 ? 'up' : 'dn');
      fill($('fund-rows'), f.rows, [{ f: 'name', cls: 'l sym' }, { f: 'value', fmt: val }, { f: 'chg_1d', fmt: ch, cls: (r) => dir(r.chg_1d) },
        { f: 'chg_1w', fmt: ch, cls: (r) => dir(r.chg_1w) }, { f: 'chg_1m', fmt: ch, cls: (r) => dir(r.chg_1m) },
        { f: 'p25', fmt: (p, r) => (p == null || r.p75 == null ? '—' : p.toFixed(2) + '–' + r.p75.toFixed(2)) },
        { f: 'volume', fmt: (n) => (n == null ? '—' : Math.round(n).toLocaleString()) }, { f: 'date', fmt: per }, { f: 'note', cls: 'l nm' }]);
      $('fund-sub').textContent = 'as of ' + per(f.date) + ' · Massive';
      $('fund-note').textContent = 'Rate changes in basis points, amounts in $bn. SOFR above IORB, or a widening 25th–75th band, signals tighter funding; heavy ON RRP use signals excess cash.' +
        (f.last_move ? ` Last FOMC move: ${f.last_move.from[0].toFixed(2)}–${f.last_move.from[1].toFixed(2)}% → ${f.last_move.to[0].toFixed(2)}–${f.last_move.to[1].toFixed(2)}% on ${fx.date(f.last_move.date)}.` : '') +
        (x.saved ? ` Fetched ${fx.ago(x.saved)}.` : '');
    }
    // economy
    const e = x && x.economy, tb = $('econ-rows');
    if (!e || !e.length) { fill(tb, null, [1, 2, 3, 4, 5, 6], why); $('econ-sub').textContent = '—'; $('econ-note').textContent = ''; return; }
    const fv = (n, r) => (n == null ? '—' : r.unit === '%' ? n.toFixed(2) + '%' : r.unit === 'bp' ? n.toFixed(0) + 'bp' : r.unit === 'M' ? n.toFixed(2) + 'M' : r.unit === '$' ? '$' + n.toFixed(2) : n.toFixed(1));
    const fc = (n, r) => (n == null ? '—' : Math.abs(n) < 0.005 ? '0.00' : r.group === 'Treasury yields' && r.unit === '%' ? fx.bp(n * 100) + 'bp' : (n > 0 ? '+' : '') + n.toFixed(r.unit === 'bp' ? 0 : 2) + (r.unit === 'bp' ? 'bp' : r.unit === '%' ? 'pp' : ''));
    let grp = null; const rows = [];
    e.forEach((r) => {
      if (r.group !== grp) { grp = r.group; rows.push(el('tr', { className: 'day' }, el('td', { colSpan: 6, textContent: grp.toUpperCase() }))); }
      rows.push(el('tr', null, el('td', { className: 'l', textContent: r.name }), el('td', { textContent: fv(r.value, r) }), el('td', { className: 'nm', textContent: fv(r.prev, r) }),
        el('td', { className: r.chg == null || Math.abs(r.chg) < 0.005 ? 'flat' : r.chg > 0 ? 'up' : 'dn', textContent: fc(r.chg, r) }), el('td', { textContent: per(r.date) }), el('td', { className: 'l nm', textContent: r.note || '' })));
    });
    tb.replaceChildren(...rows);
    $('econ-sub').textContent = e.length + ' series · Massive';
    $('econ-note').textContent = (x.source || 'Massive') + '. YoY/MoM computed from the index levels. Up/down colours show direction only, not good or bad.' + (x.saved ? ` Fetched ${fx.ago(x.saved)}; refreshed every 6 h.` : '');
  }

  // ---------- Narwhal: rate odds, world yields, auctions, positioning (build data only; tools/narwhal.py) ----------
  function renderNarwhal(m) {
    const x = (m.narwhal !== undefined ? m.narwhal : (state.extras || {}).narwhal) || {};
    const feed = ((m.feeds || (state.extras || {}).feeds) || []).find((f) => f.id === 'narwhal');
    const why = state.loading ? 'Loading…' : 'Not available yet: ' + (feed ? (feed.ok === null ? MM_WEBFEEDS.usable() ? 'Narwhal refuses calls from web pages, so this window fills only on the local server (start-lan-server.bat).' : 'save a Narwhal key in ⚙ SETTINGS → KEYS & LOGINS at http://localhost:8080/ on the PC that runs the local server.' : feed.detail) : 'waiting for the next data build.');
    const none = (n) => Array(n).fill(1);
    const p0 = (v) => (bad(v) ? '—' : (v * 100).toFixed(0) + '%');
    const int = (v) => (bad(v) ? '—' : Math.round(v).toLocaleString('en-US'));
    const sint = (v) => (bad(v) ? '—' : (v > 0 ? '+' : '') + int(v));
    const saved = x.saved ? ` Fetched ${fx.ago(x.saved)}.` : '';
    // central banks
    const pol = x.policy || [];
    fill($('pol-rows'), pol, [{ f: 'name', cls: 'l sym' }, { node: (r) => fx.date(r.meetings[0].date), cls: 'l' },
      { node: (r) => p0(r.meetings[0].p_cut), cls: (r) => (r.meetings[0].p_cut > 0.5 ? 'dn' : '') }, { node: (r) => p0(r.meetings[0].p_hold), cls: (r) => (r.meetings[0].p_hold > 0.5 ? 'surp' : '') },
      { node: (r) => p0(r.meetings[0].p_hike), cls: (r) => (r.meetings[0].p_hike > 0.5 ? 'up' : '') }, { node: (r) => fx.bp(r.meetings[0].exp_bp), cls: (r) => fx.dir(r.meetings[0].exp_bp) },
      { node: (r) => (r.meetings.length > 1 ? fx.date(r.meetings[r.meetings.length - 1].date) : '—'), cls: 'l' },
      { node: (r) => (r.meetings.length > 1 ? fx.bp(r.meetings[r.meetings.length - 1].cum_bp) : '—'), cls: (r) => (r.meetings.length > 1 ? fx.dir(r.meetings[r.meetings.length - 1].cum_bp) : 'flat') }], why);
    $('pol-sub').textContent = pol.length ? 'Kalshi + Polymarket · Narwhal' : '—';
    $('pol-note').textContent = pol.length ? 'Odds from prediction markets, so the Fed row can differ from the fed funds futures window. Thinly traded meetings can be noisy.' + saved : '';
    // world yields + inflation expectations
    const yl = x.yields || [], y = (r, t) => (r.yields || {})[t] || {}, py = (v) => (bad(v) ? '—' : (+v).toFixed(2));
    const col = (t) => [{ node: (r) => py(y(r, t).y), cls: t === '10y' ? 'surp' : '' }, { node: (r) => fx.bp(y(r, t).d1), cls: (r) => fx.dir(y(r, t).d1) }];
    const s210 = (r) => (bad(y(r, '10y').y) || bad(y(r, '2y').y) ? null : Math.round((y(r, '10y').y - y(r, '2y').y) * 100));
    fill($('gy-rows'), yl, [{ f: 'name', cls: 'l sym' }, ...col('2y'), ...col('5y'), ...col('10y'), { node: (r) => fx.bp(y(r, '10y').w1), cls: (r) => fx.dir(y(r, '10y').w1) }, ...col('30y'),
      { node: (r) => sint(s210(r)), cls: (r) => (s210(r) < 0 ? 'dn' : '') }, { f: 'vs_us', fmt: sint }, { f: 'date', fmt: fx.date }], why);
    $('gy-kpis').replaceChildren(...(x.inflation || []).map((i) => el('div', null, el('span', { textContent: i.name }), el('b', { textContent: py(i.value) + '%', title: 'as of ' + i.period }))));
    $('gy-sub').textContent = yl.length ? 'Daily official curves · Narwhal' : '—';
    $('gy-note').textContent = yl.length ? 'Closing curves from each central bank or treasury; the UK and Australia can run a week or more behind, and curve methods differ, so check As of before comparing. Breakevens and the 5Y5Y forward are the US inflation rates priced by nominal and inflation-linked Treasuries.' + saved : '';
    // auctions
    const au = x.auctions || {}, sec = (r) => (r.term || '') + ' ' + ({ tips: 'TIPS', frn: 'FRN', cmb: 'cash bill' }[r.type] || r.type || '') + (r.reopening ? ' (reopening)' : '');
    const share = (v) => (bad(v) ? '—' : (+v).toFixed(0) + '%'), bn = (v) => (bad(v) ? '—' : (+v).toFixed(0));
    fill($('aucu-rows'), au.upcoming, [{ f: 'date', fmt: fx.date, cls: 'l' }, { f: 'time', cls: 'l' }, { node: sec, cls: 'l sym' }, { f: 'size_bn', fmt: bn }], x.saved ? 'No auctions announced.' : why);
    fill($('aucr-rows'), au.results, [{ f: 'date', fmt: fx.date, cls: 'l' }, { node: sec, cls: 'l sym' }, { f: 'size_bn', fmt: bn },
      { f: 'rate', fmt: (v, r) => (bad(v) ? '—' : (+v).toFixed(3) + '%' + (r.rate_kind === 'yield' ? '' : ' ' + r.rate_kind)) }, { f: 'btc', fmt: (v) => (bad(v) ? '—' : (+v).toFixed(2)), cls: 'surp' },
      { f: 'indirect', fmt: share }, { f: 'direct', fmt: share }, { f: 'dealer', fmt: share }], x.saved ? 'No results yet.' : why);
    $('auc-sub').textContent = x.auctions ? 'TreasuryDirect · Narwhal' : '—';
    $('auc-note').textContent = x.auctions ? 'Higher bid-to-cover and indirect share mean stronger demand; a high dealer share means weaker demand. Shares are of the accepted amount.' + saved : '';
    // positioning
    const cot = x.positions || [];
    fill($('cot-rows'), cot, [{ f: 'name', cls: 'l sym' }, { f: 'net', fmt: sint, cls: (r) => fx.dir(r.net) + ' surp' }, { f: 'chg', fmt: sint, cls: (r) => fx.dir(r.chg) },
      { f: 'pct_oi', fmt: fx.pct, cls: (r) => fx.dir(r.pct_oi) }, { f: 'long', fmt: int }, { f: 'short', fmt: int }, { f: 'oi', fmt: int }, { f: 'date', fmt: fx.date }], why);
    $('cot-sub').textContent = cot.length ? 'Commitments of Traders · Narwhal' : '—';
    $('cot-note').textContent = cot.length ? 'Contracts held by large speculators (non-commercial traders), futures only. Usually counted on Tuesday and published on Friday.' : '';
  }

  // ---------- crypto (live from CoinGecko, snapshot as fallback) ----------
  const STABLE = new Set('usdt usdc dai usde fdusd usds busd tusd pyusd usdd usd1 rlusd usdtb usdf gusd usdp eurc bsc-usd syrupusdc susde susds'.split(' '));
  const WRAPPED = /^(w|st|wst|we|cb|jito|r|m|bn)?(eth|btc|sol|bnb)$|^(steth|wsteth|weeth|wbeth|wbtc|cbbtc|reth|meth|jitosol|bnsol|msol|lbtc|solvbtc|tbtc|ezeth|rseth)$/;
  async function loadCrypto() {
    const cg = API.proxyCanData ? 'proxy/coingecko' : C.cryptoApi;   // local server: one shared, cached CoinGecko call for the LAN
    try {
      const [mk, gl] = await Promise.all([
        fetch(cg + '/coins/markets?vs_currency=usd&order=market_cap_desc&per_page=40&page=1&sparkline=true&price_change_percentage=1h,24h,7d', { cache: 'no-store' }),
        fetch(cg + '/global', { cache: 'no-store' }).catch(() => null)]);
      if (!mk.ok) throw new Error('CoinGecko ' + mk.status + (mk.status === 429 ? ' (rate limit, retry in a minute)' : ''));
      const rows = (await mk.json()).filter((c) => !STABLE.has(String(c.symbol).toLowerCase()) && !(WRAPPED.test(String(c.symbol).toLowerCase()) && !['eth', 'btc', 'sol', 'bnb'].includes(String(c.symbol).toLowerCase()))).slice(0, 10);
      const g = gl && gl.ok ? (await gl.json()).data : null;
      state.crypto = { rows, global: g, time: new Date().toISOString() }; state.cryptoErr = null;
      Object.entries(state.live || {}).forEach(([k, d]) => { if (/-USD$/.test(k) && d.time && Date.parse(d.time) > Date.now() - 120000) onTick(k, d); });
    } catch (e) { state.cryptoErr = e.message; }
  }
  const big = (v) => (bad(v) ? '—' : v >= 1e12 ? '$' + (v / 1e12).toFixed(2) + 'T' : v >= 1e9 ? '$' + (v / 1e9).toFixed(1) + 'B' : '$' + (v / 1e6).toFixed(0) + 'M');
  const cpx = (v) => (bad(v) ? '—' : nf(v >= 1000 ? 2 : v >= 1 ? 3 : v >= 0.01 ? 4 : 6).format(v));
  function spark(arr) {
    if (!arr || arr.length < 2) return '—';
    const W = 110, H = 24, lo = Math.min(...arr), hi = Math.max(...arr), up = arr[arr.length - 1] >= arr[0];
    const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, width: W, height: H, class: 'bb-spark', role: 'img', 'aria-label': '7-day price, ' + (up ? 'up' : 'down') });
    svg.append(svgEl('path', { fill: 'none', stroke: up ? '#3fe36b' : '#ff4d4d', 'stroke-width': 1.2,
      d: arr.map((v, i) => (i ? 'L' : 'M') + (i / (arr.length - 1) * W).toFixed(1) + ',' + (H - 2 - (v - lo) / ((hi - lo) || 1) * (H - 4)).toFixed(1)).join('') }));
    return svg;
  }
  function renderCrypto(m) {
    const cx = state.crypto;
    if (cx && cx.rows.length) {
      $('cx-sub').textContent = 'Live · ' + (cx.src === 'Coinbase' ? 'Coinbase stream + CoinGecko' : 'CoinGecko') + ' · ' + fx.clock(cx.time) + ' ET';
      const g = cx.global;
      $('cx-kpis').replaceChildren(...(g ? [
        el('div', null, el('span', { textContent: 'Total crypto market cap' }), el('b', null, big(g.total_market_cap.usd) + ' ', el('span', { className: fx.dir(g.market_cap_change_percentage_24h_usd), textContent: '(' + fx.pct(g.market_cap_change_percentage_24h_usd) + ' 24h)' }))),
        el('div', null, el('span', { textContent: 'BTC dominance' }), el('b', { textContent: (g.market_cap_percentage.btc || 0).toFixed(1) + '%' })),
        el('div', null, el('span', { textContent: 'ETH dominance' }), el('b', { textContent: (g.market_cap_percentage.eth || 0).toFixed(1) + '%' })),
        el('div', null, el('span', { textContent: '24h volume' }), el('b', { textContent: big(g.total_volume.usd) }))] : []));
      fill($('cx-rows'), cx.rows, [{ f: 'market_cap_rank' }, { f: 'symbol', fmt: (v) => String(v).toUpperCase(), cls: 'sym' }, COL.name,
        { f: 'current_price', fmt: cpx, cls: 'surp' },
        { f: 'price_change_percentage_1h_in_currency', fmt: fx.pct, cls: (r) => fx.dir(r.price_change_percentage_1h_in_currency) },
        { f: 'price_change_percentage_24h_in_currency', fmt: fx.pct, cls: (r) => fx.dir(r.price_change_percentage_24h_in_currency) },
        { f: 'price_change_percentage_7d_in_currency', fmt: fx.pct, cls: (r) => fx.dir(r.price_change_percentage_7d_in_currency) },
        { f: 'high_24h', fmt: cpx }, { f: 'low_24h', fmt: cpx }, { f: 'market_cap', fmt: big }, { f: 'total_volume', fmt: big },
        { node: (r) => spark(r.sparkline_in_7d && r.sparkline_in_7d.price), cls: 'l' }]);
      $('cx-note').textContent = 'Prices stream tick-by-tick from Coinbase where listed; rankings, market caps, 7-day charts and other coins from the CoinGecko public API, loaded by your browser on every refresh (stablecoins and wrapped tokens left out). Crypto trades 24/7; changes are rolling 1h / 24h / 7d.' + (state.cryptoErr ? ' Last update failed: ' + state.cryptoErr : '');
      return;
    }
    const q = qs(m, (m.groups && m.groups.crypto) || ((state.extras || {}).groups || {}).crypto);
    const qq = q.length ? q : ((state.extras && state.extras.quotes) ? ((state.extras.groups || {}).crypto || []).map((s) => state.extras.quotes[s]).filter(Boolean) : []);
    $('cx-sub').textContent = qq.length ? 'Snapshot · Yahoo Finance' : '—'; $('cx-kpis').replaceChildren();
    fill($('cx-rows'), qq.map((r, i) => Object.assign({ rank: i + 1 }, r)), [{ f: 'rank' }, COL.sym, COL.name, { f: 'last', fmt: cpx, cls: 'surp' }, { f: 'x', fmt: () => '—' },
      { f: 'chg_pct', fmt: fx.pct, cls: (r) => fx.dir(r.chg_pct) }, { f: 'x', fmt: () => '—' }, { f: 'high', fmt: cpx }, { f: 'low', fmt: cpx }, { f: 'x', fmt: () => '—' }, COL.vol, { f: 'x', fmt: () => '' }],
      state.loading ? 'Loading…' : 'Crypto prices unavailable.');
    $('cx-note').textContent = 'Live CoinGecko prices unavailable' + (state.cryptoErr ? ' (' + state.cryptoErr + ')' : '') + '; showing the snapshot (Yahoo Finance, change vs UTC day open).';
  }

  // ---------- live stream: prices arrive between snapshots and are drawn as they come in ----------
  state.live = {};
  const liveNames = { crypto: 'Crypto', stocks: 'Stocks', markets: 'Futures·Idx·FX·Rates' };
  function liveStatus(srcs) {
    const box = $('live-status'), ks = Object.keys(srcs);
    box.hidden = !ks.length;
    box.replaceChildren(el('b', { textContent: 'LIVE ' }), ...ks.map((k) => el('span', { className: 'lv ' + srcs[k].state, title: srcs[k].note || srcs[k].state, textContent: '● ' + (liveNames[k] || k) + ' ' })));
  }
  function applyTick(q, d) {
    if (!q || d.last == null || !Number.isFinite(+d.last)) return false;
    if (q.time && d.time && Date.parse(d.time) < Date.parse(q.time)) return false;   // never go back in time
    q.last = +d.last; if (d.time) q.time = d.time; q.live = d.src || true;
    if (q.kind === 'crypto' && d.open) q.prev_close = d.open;                          // crypto: rolling 24h
    else if (q.prev_close == null && d.prev_close != null) q.prev_close = d.prev_close;
    const pc = q.prev_close;
    if (pc) { q.chg = q.last - pc; q.chg_pct = (q.last / pc - 1) * 100; if (q.kind === 'yield') q.chg_bp = Math.round((q.last - pc) * 1000) / 10; }
    if (q.kind === 'crypto' && d.high != null && d.low != null) { q.high = d.high; q.low = d.low; return true; }
    if (d.high != null) q.high = Math.max(q.high ?? d.high, d.high); else if (q.high != null) q.high = Math.max(q.high, q.last);
    if (d.low != null) q.low = Math.min(q.low ?? d.low, d.low); else if (q.low != null) q.low = Math.min(q.low, q.last);
    return true;
  }
  function deriveLive(m) {                       // recompute indicated opens and fair value from live futures
    const Q = m.quotes || {}, r2 = (v) => Math.round(v * 100) / 100;
    (m.openings || []).forEach((o) => {
      const f = Q[o.fut_symbol], ix = Q[o.symbol];
      if (f && f.live) { o.fut_last = f.last; o.fut_time = f.time; }
      if (o.mode === 'closed' && f && f.live && o.fut_ref && o.ref_close) { o.indicated = r2(o.ref_close * f.last / o.fut_ref); o.as_of = f.time; }
      if (o.mode === 'live' && ix && ix.live) o.close = ix.last;
      if (o.close != null && o.prev_close) o.day_chg_pct = r2((o.close / o.prev_close - 1) * 100);
      if (o.indicated != null && o.ref_close) { o.gap = r2(o.indicated - o.ref_close); o.gap_pct = r2((o.indicated / o.ref_close - 1) * 100); }
    });
    const fv = m.fairvalue;
    (fv && fv.rows || []).forEach((r) => {
      const f = Q[r.fut_symbol], ix = Q[r.symbol];
      if (f && f.live) Object.assign(r, { fut_last: f.last, fut_chg: f.chg, fut_chg_pct: f.chg_pct, fut_time: f.time });
      if (fv.cash_open && ix && ix.live) r.cash = ix.last;
      r.premium = r2(r.fut_last - r.cash); r.prem_vs_fv = r2(r.premium - r.fair_value);
      if (!fv.cash_open && r.cash) { const carry = r.fair_value / r.cash, o = r.fut_last / (1 + carry); r.fv_open = r2(o); r.fv_gap = r2(o - r.cash); r.fv_gap_pct = r2((o / r.cash - 1) * 100); }
    });
  }
  let liveT = null;
  const liveRender = () => { if (!liveT) liveT = setTimeout(() => { liveT = null; if (state.model) { deriveLive(state.model); render(true); } }, 700); };
  function onTick(sym, d) {
    state.live[sym] = d;
    let hit = false;
    [state.model, state.extras].forEach((m) => { if (m && m.quotes && applyTick(m.quotes[sym], d)) hit = true; });
    const base = sym.replace(/-USD$/, '').toLowerCase();
    ((state.crypto || {}).rows || []).forEach((c) => {
      if (String(c.symbol).toLowerCase() !== base) return;
      c.current_price = d.last; hit = true;
      if (d.open) c.price_change_percentage_24h_in_currency = (d.last / d.open - 1) * 100;
      if (d.high) c.high_24h = d.high; if (d.low) c.low_24h = d.low;
      state.crypto.time = d.time || new Date().toISOString(); state.crypto.src = 'Coinbase';
    });
    if (hit) liveRender();
  }
  function applyLiveTo(m) { if (m && m.quotes) Object.entries(state.live).forEach(([sym, d]) => applyTick(m.quotes[sym], d)); }
  function startLive() {
    const s = API.settings();
    if (s.liveOff) { MM_LIVE.stop(); return; }
    const base = API.proxyAvailable && API.proxyCanLive ? 'proxy' : '';   // quotes come only through a local server
    MM_LIVE.start({ model: state.model && state.model.provider === 'snapshot' ? state.model : state.extras || state.model, settings: s, proxyBase: base, streamBase: API.proxyCanStream ? new URL('proxy', location.href).href : '', pollSec: API.proxyCanData ? 10 : 15, onTick, onStatus: liveStatus });
  }

  // ---------- FEEDS indicator: health of every data source ----------
  const dot = (st) => el('span', { className: 'd ' + st, textContent: st === 'off' ? '○' : '●' });
  function feedRows() {
    const m = state.model && state.model.provider === 'snapshot' ? state.model : state.extras || state.model || {};
    const rows = [], live = MM_LIVE.sources, s = API.settings();
    const age = m.generated_at ? (Date.now() - Date.parse(m.generated_at)) / 60000 : null;
    rows.push({ group: 'Snapshot (GitHub build)', name: 'Snapshot data file', st: age == null ? 'bad' : age < staleAfterMin() ? 'ok' : age < 120 ? 'warn' : 'bad',
      detail: age == null ? (state.error || 'not loaded') : 'built ' + fx.ago(m.generated_at), at: m.generated_at });
    const own = state.server && state.server.web ? state.server.feeds || [] : [];   // keyed feeds this browser runs itself
    (m.feeds || []).filter((f) => !(f.ok === null && own.some((x) => x.id === f.id)))
      .map((f) => (own.length && f.ok === null && /^massive/.test(f.id) ? Object.assign({}, f, { detail: 'only on the local server' + (f.id === 'massive' ? '; futures changes here are against Yahoo\'s previous close' : '') }) : f)).forEach((f) => rows.push({ group: 'Build feeds: ' + f.group, name: f.name, st: f.ok === null ? 'off' : f.ok ? (f.detail === 'cached' ? 'ok' : 'ok') : (f.detail || '').includes('waiting') ? 'warn' : 'bad', detail: f.detail, at: f.at }));
    const lv = (k, name, offMsg) => { const x = live[k];
      rows.push({ group: 'Live feeds (this browser)', name, st: !x ? 'off' : x.state === 'live' ? 'ok' : x.state === 'error' ? 'bad' : 'warn', detail: x ? x.note || x.state : offMsg, at: x ? new Date(x.at).toISOString() : null }); };
    lv('stocks', 'Stock stream (Finnhub)', s.finnhubKey || API.proxyCanStream ? 'not started' : 'needs a Finnhub key: ' + KEYS_AT);
    lv('markets', 'Quote relay (futures, indices, FX, rates; stocks when the stream is down)', 'only on the local server; prices here come from the snapshot');
    lv('crypto', 'Crypto stream (Coinbase)', 'off');
    const w = state.server, wg = w && w.web ? 'This browser (your saved keys)' : 'Local server (data refresh)';
    if (w) {
      if (!w.web || w.error) rows.push({ group: wg, name: 'Data jobs', st: w.error ? 'bad' : 'ok', detail: w.error || 'read ' + fx.ago(w.generated_at), at: w.generated_at });
      (w.feeds || []).forEach((f) => rows.push({ group: wg, name: f.name, st: f.ok === null ? 'off' : f.ok ? (/failed/.test(f.detail || '') ? 'warn' : 'ok') : 'bad', detail: f.detail, at: f.at }));
    } else rows.push({ group: wg, name: 'Data jobs', st: 'off', detail: 'only on the local server; the snapshot builds supply this data here', at: null });
    rows.push({ group: 'Live feeds (this browser)', name: 'CoinGecko crypto rankings', st: state.crypto && !state.cryptoErr ? 'ok' : state.cryptoErr ? (state.crypto ? 'warn' : 'bad') : 'off', detail: state.cryptoErr || (state.crypto ? 'ok' : 'not loaded'), at: state.crypto && state.crypto.time });
    return rows;
  }
  function renderFeeds() {
    const rows = feedRows();
    const stock = rows.filter((r) => /Massive futures|Yahoo|Stock stream|Quote relay|Snapshot data/.test(r.name) && r.st !== 'off');
    const worst = (rs) => (rs.some((r) => r.st === 'bad') ? 'bad' : rs.some((r) => r.st === 'warn') ? 'warn' : rs.length ? 'ok' : 'off');
    const others = rows.filter((r) => !stock.includes(r) && r.st !== 'off');
    $('feeds-dots').replaceChildren(dot(worst(stock)), dot(worst(others)));
    $('btn-feeds').title = 'Data feeds — stocks & prices: ' + worst(stock) + ', other feeds: ' + worst(others) + '. Click for details.';
    if (!$('feeds').open) return;
    const ok = rows.filter((r) => r.st === 'ok').length;
    $('feeds-sub').textContent = ok + ' of ' + rows.filter((r) => r.st !== 'off').length + ' active feeds working';
    const tb = $('feeds-rows'); tb.replaceChildren(); let g = null;
    rows.forEach((r) => {
      if (r.group !== g) { g = r.group; tb.append(el('tr', { className: 'grp' }, el('td', { colSpan: 4, textContent: g.toUpperCase() }))); }
      tb.append(el('tr', null, el('td', { className: 'l', textContent: r.name }), el('td', { className: 'l' }, dot(r.st), ' ' + { ok: 'working', warn: 'degraded', bad: 'failing', off: 'not set up' }[r.st]),
        el('td', { className: 'l nm', textContent: r.detail || '' }), el('td', { textContent: r.at ? fx.time(r.at) + ' ET' : '—' })));
    });
  }
  $('btn-feeds').addEventListener('click', () => { $('feeds').showModal(); renderFeeds(); });
  setInterval(renderFeeds, 5000);

  // ---------- settings ----------
  const dlg = $('settings'), form = $('settings-form'), FIELDS = ['refreshMode', 'refreshSec', 'ghToken', 'finnhubKey', 'livePollSec'];
  $('refresh-buttons').addEventListener('click', (e) => { const b = e.target.closest('button[data-s]'); if (b) { form.elements.refreshSec.value = b.dataset.s; form.elements.refreshMode.value = 'fixed'; } });
  // Two tabs in one form: SAVE saves both, and nothing typed is lost when switching.
  const TABS = ['general', 'keys'];
  function showTab(name, focus) {
    TABS.forEach((t) => {
      const b = $('tab-' + t), on = t === name;
      b.setAttribute('aria-selected', on); b.tabIndex = on ? 0 : -1; $('pane-' + t).hidden = !on;
      if (on && focus) b.focus();
    });
  }
  TABS.forEach((t, i) => {
    $('tab-' + t).addEventListener('click', () => showTab(t));
    $('tab-' + t).addEventListener('keydown', (e) => { if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); showTab(TABS[1 - i], true); } });
  });
  form.addEventListener('invalid', (e) => { const p = e.target.closest('.bb-pane'); if (p) showTab(p.id.slice(5)); }, true);   // show the tab with the field to fix

  // On the website the keys are kept in this browser (js/webfeeds.js). Narwhal refuses calls from web pages, and Alpaca's paid key stays on the PC.
  const WEB_KEYS = [['FINNHUB_API_KEY', 'Finnhub', 'live stock stream, market news, earnings dates'], ['MASSIVE_API_KEY', 'Massive', 'funding conditions, US economy'],
    ['ALPHAVANTAGE_API_KEY', 'Alpha Vantage', 'payrolls, retail sales, GDP'], ['EULERPOOL_API_KEY', 'Eulerpool', 'credit windows']];
  let webKeys = false;   // the open dialog edits this browser's keys
  // Keys the LAN server uses. The page learns only whether each one is saved; typed values go to that server, never to storage.
  const SERVER_KEYS = [['FINNHUB_API_KEY', 'Finnhub', 'stock and FX stream, news, earnings'],  ['MASSIVE_API_KEY', 'Massive', 'settlements, funding, economy'], ['ALPHAVANTAGE_API_KEY', 'Alpha Vantage', 'payrolls, retail sales, GDP'],
    ['EULERPOOL_API_KEY', 'Eulerpool', 'credit windows'], ['NARWHAL_API_KEY', 'Narwhal', 'rate odds, world yields, auctions, positioning'], ['ALPACA_API_KEY_ID', 'Alpaca key ID', 'real-time stock stream'],
    ['ALPACA_API_SECRET_KEY', 'Alpaca secret key', 'real-time stock stream'], ['BLS_CONTACT_EMAIL', 'BLS contact email', 'release calendar']];
  const settingsErr = (msg) => { $('settings-err').textContent = msg || ''; $('settings-err').hidden = !msg; };
  function renderServerKeys(h) {
    webKeys = !h && MM_WEBFEEDS.usable();
    const note = $('sk-note'), rows = $('sk-rows'), edit = webKeys || !!(h && h.keys_editable);
    $('sk-title').textContent = webKeys ? 'Data provider keys (saved in this browser)' : 'Data provider keys (local server)';
    $('fh-own').hidden = webKeys;   // the Finnhub key is in the list above
    rows.replaceChildren();
    if (!h && !webKeys) {
      note.textContent = 'Keys can\'t be saved in this copy. Use the website, or the local server on your PC (start-lan-server.bat).';
      return;
    }
    note.textContent = webKeys ? 'The website uses only the keys you save here, never GitHub secrets. They stay in this browser, unencrypted, and each goes only to its own provider, so use a device that is yours. Every other browser or device needs them typed in again. Leave a field empty to keep what is saved.'
      : edit ? 'Saved encrypted on this PC and used right away. Saved keys are never shown. Leave a field empty to keep what is saved. The website keeps its own copies, in each browser.'
      : 'Keys can be changed only on the PC that runs the server, at http://localhost:' + (location.port || 80) + '/. This device shows which ones are saved.';
    const have = webKeys ? MM_WEBFEEDS.keysOf(API.settings()) : h.keys;
    (webKeys ? WEB_KEYS : SERVER_KEYS).forEach(([k, name, use]) => {
      const saved = !!have[k], label = el('span', null, el('b', { textContent: name }), ' ' + use), state = el('span', { className: 'bb-key-st' + (saved ? ' on' : ''), textContent: saved ? '● saved' : '○ not set' });
      if (!edit) { rows.append(el('div', { className: 'bb-key' }, label, state)); return; }
      const input = el('input', { type: k === 'BLS_CONTACT_EMAIL' ? 'text' : 'password', autocomplete: 'new-password', spellcheck: false, placeholder: saved ? 'type a new one to replace it' : '' });
      input.dataset.key = k; input.setAttribute('aria-label', name);
      const row = el('div', { className: 'bb-key' }, label, state, input);
      if (saved) {
        const rm = el('input', { type: 'checkbox' }); rm.dataset.remove = k;
        rm.addEventListener('change', () => { input.disabled = rm.checked; if (rm.checked) input.value = ''; });
        row.append(el('label', { className: 'bb-check' }, rm, ' Remove'));
      }
      rows.append(row);
    });
  }
  let settingsOpen = 0, newKeys = null;
  function openSettings() {
    const s = API.settings(), n = ++settingsOpen;
    FIELDS.forEach((k) => { form.elements[k].value = s[k] ?? ''; });
    form.elements.liveOn.checked = !s.liveOff;
    settingsErr(''); showTab('general'); newKeys = null; webKeys = false; $('fh-own').hidden = false;
    $('sk-rows').replaceChildren(); $('sk-note').textContent = 'Checking the local server…';
    API.serverKeys().then((h) => { if (n === settingsOpen && dlg.open) renderServerKeys(h); });
    if (!dlg.open) dlg.showModal();
  }
  $('settings-cancel').addEventListener('click', () => dlg.close('cancel'));
  form.addEventListener('submit', async (e) => {
    const change = { set: {}, remove: [...form.querySelectorAll('input[data-remove]:checked')].map((x) => x.dataset.remove) };
    form.querySelectorAll('input[data-key]').forEach((x) => { const v = x.value.trim(); if (v) change.set[x.dataset.key] = v; });
    if (!change.remove.length && !Object.keys(change.set).length) return;   // no provider key touched: the form closes itself
    if (webKeys) {   // kept with this browser's other settings when the form closes
      const bad = Object.keys(change.set).find((k) => !/^[\x21-\x7e]{1,300}$/.test(change.set[k]));
      if (bad) { e.preventDefault(); showTab('keys'); settingsErr('Keys not saved: ' + WEB_KEYS.find((x) => x[0] === bad)[1] + ' has spaces or characters a key cannot contain'); return; }
      const k = Object.assign(MM_WEBFEEDS.keysOf(API.settings()), change.set);
      change.remove.forEach((n) => { delete k[n]; });
      form.elements.finnhubKey.value = k.FINNHUB_API_KEY || ''; delete k.FINNHUB_API_KEY;
      newKeys = k; return;
    }
    e.preventDefault();
    settingsErr(''); $('settings-save').disabled = true;
    try { await API.saveServerKeys(change); await API.detectProxy(); dlg.close('save'); }
    catch (err) { showTab('keys'); settingsErr('Keys not saved: ' + err.message); }
    finally { $('settings-save').disabled = false; }
  });
  dlg.addEventListener('close', async () => {
    settingsOpen++; $('sk-rows').replaceChildren();   // typed keys don't stay in the page
    if (dlg.returnValue !== 'save') return;
    const old = API.settings(), s = API.settings();
    if (newKeys) { s.keys = newKeys; newKeys = null; }
    FIELDS.forEach((k) => { if (k !== 'refreshSec') s[k] = form.elements[k].value.trim(); });
    s.refreshSec = Math.max(15, +form.elements.refreshSec.value || 300);
    s.liveOff = !form.elements.liveOn.checked;
    API.save(s);
    if (MM_WEBFEEDS.usable()) await MM_WEBFEEDS.keysChanged(old, s);
    schedule(); state.model = null; render(); refresh().then(() => { startLive(); runWebFeeds(); });
  });
  $('btn-settings').addEventListener('click', openSettings);
  $('btn-refresh').addEventListener('click', () => pullNow(false));
  $('btn-refresh').title = 'Pull the newest data now';
  document.addEventListener('visibilitychange', () => { if (!document.hidden && state.updated && Date.now() - state.updated > 30000) refresh(); });
  let rt; window.addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(render, 150); });

  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) navigator.serviceWorker.register('sw.js').catch(() => {});
  render();
  API.detectProxy().then(async () => { schedule(); await refresh(); startLive(); pullNow(true); runWebFeeds(); });
})();
