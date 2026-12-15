// Window manager: drag to reorder, close, widen/narrow, reopen, and add watchlist windows.
// Layout is saved in this browser (localStorage 'mm.layout.v1').
(() => {
  const KEY = 'mm.layout.v1';
  const $ = (id) => document.getElementById(id);
  const el = (tag, props, ...kids) => { const e = document.createElement(tag); if (props) Object.assign(e, props); e.append(...kids.filter((k) => k != null)); return e; };
  const grid = $('grid');
  const builtin = [...grid.querySelectorAll(':scope > .bb-panel')];
  const defaults = { order: builtin.map((p) => p.id), wide: Object.fromEntries(builtin.map((p) => [p.id, p.classList.contains('wide')])) };
  let L = load(), model = null;

  function load() {
    let s = {};
    try { s = JSON.parse(localStorage.getItem(KEY) || '{}'); } catch (e) { s = {}; }
    return { order: Array.isArray(s.order) ? s.order : [], closed: Array.isArray(s.closed) ? s.closed : [], wide: s.wide || {}, size: s.size || {}, custom: Array.isArray(s.custom) ? s.custom : [] };
  }
  let toastT;
  function toast(msg, err) {
    let t = $('bb-toast');
    if (!t) { t = el('div', { id: 'bb-toast', className: 'bb-toast', role: 'status' }); document.body.append(t); }
    t.textContent = msg; t.classList.toggle('err', !!err); t.classList.add('show');
    clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('show'), err ? 6000 : 1600);
  }
  function save(quiet) {
    try {
      localStorage.setItem(KEY, JSON.stringify(L));
      if (JSON.parse(localStorage.getItem(KEY)).order.join() !== L.order.join()) throw new Error('not stored');
      if (!quiet) toast('Layout saved ✓');
    } catch (e) { toast('Could not save the layout: this browser is blocking storage (private mode?). Use ▦ WINDOWS → COPY LAYOUT CODE to keep it.', true); }
  }
  // layout code: share/restore a layout across devices and browsers
  const encode = () => btoa(unescape(encodeURIComponent(JSON.stringify(L))));
  function importCode(code) {
    const s = JSON.parse(decodeURIComponent(escape(atob(String(code).trim().replace(/^.*[#&?]layout=/, '')))));
    if (!s || !Array.isArray(s.order)) throw new Error('not a layout code');
    L = { order: s.order, closed: s.closed || [], wide: s.wide || {}, size: s.size || {}, custom: s.custom || [] };
    panels().forEach((p) => { if (p.dataset.custom) p.remove(); });
    save(true); apply(); relayout(); toast('Layout loaded ✓');
  }
  const panels = () => [...grid.querySelectorAll(':scope > .bb-panel')];
  const title = (p) => { const s = p.querySelector('.bb-h > span'); return (s ? s.textContent : p.id).replace(/\s+/g, ' ').trim(); };
  const relayout = () => window.dispatchEvent(new Event('resize'));   // charts re-measure their width

  // ---------- custom watchlist windows ----------
  function makeCustom(c) {
    const sec = el('section', { className: 'bb-panel', id: c.id });
    sec.dataset.custom = '1';
    sec.append(el('h2', { className: 'bb-h' }, el('span', { textContent: (c.title || 'WATCHLIST').toUpperCase() }), el('small', { textContent: c.symbols.length + ' instruments' })),
      el('div', { className: 'bb-body bb-tw' }, el('table', null,
        el('thead', null, el('tr', null, ...['Symbol', 'Name', 'Last', 'Chg', '%Chg', 'High', 'Low', 'Time'].map((h, i) => el('th', { className: i === 1 ? 'l' : '', textContent: h })))),
        el('tbody'))));
    return sec;
  }
  const nf = (v, d) => (v == null || Number.isNaN(+v) ? '—' : (+v).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d }));
  const dec = (q) => (q.kind === 'yield' ? 3 : Math.abs(q.last) < 10 ? 4 : 2);
  const dir = (v) => (v == null || +v === 0 ? 'flat' : v > 0 ? 'up' : 'dn');
  const tm = (t) => (t ? new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short', hour: 'numeric', minute: '2-digit' }).format(new Date(t)) : '—');
  function renderCustom() {
    L.custom.forEach((c) => {
      const sec = $(c.id); if (!sec) return;
      sec.querySelector('.bb-h > span').textContent = (c.title || 'WATCHLIST').toUpperCase();
      const tb = sec.querySelector('tbody'), q = (model && model.quotes) || {};
      const rows = c.symbols.map((s) => q[s]).filter(Boolean);
      sec.querySelector('.bb-h small').textContent = model ? rows.length + ' of ' + c.symbols.length + ' in feed' : '';
      if (!rows.length) { tb.replaceChildren(el('tr', null, el('td', { className: 'msg', colSpan: 8, textContent: model ? 'None of these instruments are in the current data feed. Edit with ✎.' : 'Loading…' }))); return; }
      tb.replaceChildren(...rows.map((r) => {
        const d = dec(r), y = r.kind === 'yield';
        return el('tr', null, el('td', { className: 'sym', textContent: r.display || r.symbol }), el('td', { className: 'nm', textContent: r.name || '' }),
          el('td', { textContent: nf(r.last, d) }),
          el('td', { className: dir(y ? r.chg_bp : r.chg), textContent: y ? (r.chg_bp == null ? '—' : (r.chg_bp > 0 ? '+' : '') + nf(r.chg_bp, 1) + 'bp') : (r.chg > 0 ? '+' : '') + nf(r.chg, d) }),
          el('td', { className: dir(r.chg_pct), textContent: r.chg_pct == null ? '—' : (r.chg_pct > 0 ? '+' : '') + nf(r.chg_pct, 2) + '%' }),
          el('td', { textContent: nf(r.high, d) }), el('td', { textContent: nf(r.low, d) }), el('td', { textContent: tm(r.time) }));
      }));
    });
  }

  // ---------- title-bar controls ----------
  function decorate(p) {
    const h = p.querySelector('.bb-h'); if (!h || h.querySelector('.bb-wc')) return;
    const grip = el('button', { type: 'button', className: 'wb grip', textContent: '⠿', title: 'Drag to move this window' });
    grip.setAttribute('aria-label', 'Move ' + title(p));
    h.prepend(grip);
    const wc = el('span', { className: 'bb-wc' });
    if (p.dataset.custom) wc.append(el('button', { type: 'button', className: 'wb', textContent: '✎', title: 'Edit watchlist', onclick: () => openManager(p.id) }));
    wc.append(el('button', { type: 'button', className: 'wb', textContent: '⇔', title: 'Toggle full width', onclick: () => toggleWide(p) }),
      el('button', { type: 'button', className: 'wb', textContent: '✕', title: 'Close window (reopen from ▦ WINDOWS)', onclick: () => close(p.id) }));
    h.append(wc);
    const rz = el('div', { className: 'bb-rz', title: 'Drag to resize (width snaps to grid columns); double-click to reset size' });
    rz.addEventListener('pointerdown', (e) => startResize(e, p));
    rz.addEventListener('dblclick', () => { delete L.size[p.id]; delete L.wide[p.id]; save(); apply(); relayout(); });
    p.append(rz);
    grip.addEventListener('pointerdown', (e) => startDrag(e, p));
    grip.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown' && e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      e.preventDefault(); move(p.id, e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? -1 : 1); grip.focus();
    });
  }

  function apply() {
    L.custom.forEach((c) => { if (!$(c.id)) grid.append(makeCustom(c)); });
    panels().forEach((p) => { if (p.dataset.custom && !L.custom.some((c) => c.id === p.id)) p.remove(); });
    const all = panels(), ids = all.map((p) => p.id);
    const order = L.order.filter((id) => ids.includes(id));
    ids.forEach((id) => { if (!order.includes(id)) { const i = defaults.order.indexOf(id), after = defaults.order.slice(0, i).reverse().find((x) => order.includes(x)); order.splice(after ? order.indexOf(after) + 1 : order.length, 0, id); } });
    L.order = order;
    order.forEach((id) => grid.append($(id)));
    all.forEach((p) => {
      decorate(p);
      p.classList.toggle('bb-closed', L.closed.includes(p.id));
      const w = p.id in L.wide ? L.wide[p.id] : !!defaults.wide[p.id];
      p.classList.toggle('wide', w);
      sizePanel(p);
    });
    renderCustom();
  }

  // ---------- resize (corner handle): width snaps to grid columns, height is free ----------
  const ncols = () => Math.max(1, getComputedStyle(grid).gridTemplateColumns.split(' ').filter(Boolean).length);
  function sizePanel(p) {
    const z = L.size[p.id] || {}, wide = p.classList.contains('wide');
    p.style.gridColumn = !wide && z.span > 1 ? 'span ' + Math.min(z.span, ncols()) : '';
    p.style.height = z.h ? z.h + 'px' : '';
    p.classList.toggle('sized', !!z.h);
  }
  function startResize(e, p) {
    if (e.button > 0) return;
    e.preventDefault(); e.stopPropagation();
    const r0 = p.getBoundingClientRect(), x0 = e.clientX, y0 = e.clientY, n = ncols();
    const gap = parseFloat(getComputedStyle(grid).columnGap) || 0, colW = (grid.clientWidth - gap * (n - 1)) / n;
    p.classList.add('resizing');
    const onMove = (ev) => {
      const w = r0.width + ev.clientX - x0, h = Math.max(120, Math.round(r0.height + ev.clientY - y0));
      const span = Math.max(1, Math.min(n, Math.round((w + gap) / (colW + gap))));
      L.size[p.id] = { span, h };
      L.wide[p.id] = span >= n && n > 1;
      p.classList.toggle('wide', L.wide[p.id]);
      sizePanel(p);
    };
    const end = () => {
      p.classList.remove('resizing');
      window.removeEventListener('pointermove', onMove); window.removeEventListener('pointerup', end); window.removeEventListener('pointercancel', end);
      save(true); relayout();
    };
    window.addEventListener('pointermove', onMove); window.addEventListener('pointerup', end); window.addEventListener('pointercancel', end);
  }
  window.addEventListener('resize', () => panels().forEach(sizePanel));

  function close(id) { if (!L.closed.includes(id)) L.closed.push(id); save(); apply(); if ($('windows').open) list(); }
  function open(id) { L.closed = L.closed.filter((x) => x !== id); save(); apply(); relayout(); flash(id); }
  function toggleWide(p) { L.wide[p.id] = !p.classList.contains('wide'); if (L.size[p.id]) delete L.size[p.id].span; save(); apply(); relayout(); }
  function move(id, d) {
    const vis = L.order.filter((x) => !L.closed.includes(x)), i = vis.indexOf(id), j = i + d;
    if (i < 0 || j < 0 || j >= vis.length) return;
    L.order.splice(L.order.indexOf(id), 1);
    const k = L.order.indexOf(vis[j]);
    L.order.splice(d > 0 ? k + 1 : k, 0, id);
    save(); apply(); relayout();
  }
  function flash(id) { const p = $(id); if (!p) return; p.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); p.classList.remove('bb-flash'); void p.offsetWidth; p.classList.add('bb-flash'); }

  // ---------- drag to reorder (mouse, pen and touch) ----------
  function startDrag(e, p) {
    if (e.button > 0) return;
    e.preventDefault();
    p.classList.add('dragging'); document.body.classList.add('bb-dragging');
    let lastY = e.clientY, raf = 0, moved = false;
    const scroll = () => { const m = 50, v = lastY < m ? -12 : lastY > innerHeight - m ? 12 : 0; if (v) window.scrollBy(0, v); raf = requestAnimationFrame(scroll); };
    raf = requestAnimationFrame(scroll);
    const onMove = (ev) => {
      lastY = ev.clientY;
      const t = document.elementFromPoint(ev.clientX, ev.clientY), tp = t && t.closest('#grid > .bb-panel');
      if (!tp || tp === p) return;
      const r = tp.getBoundingClientRect();
      const after = tp.classList.contains('wide') || p.classList.contains('wide') ? ev.clientY > r.top + r.height / 2 : ev.clientX > r.left + r.width / 2;
      const ref = after ? tp.nextSibling : tp;
      if (ref !== p && ref !== p.nextSibling) { grid.insertBefore(p, ref); moved = true; }
    };
    const end = () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('pointermove', onMove); window.removeEventListener('pointerup', end); window.removeEventListener('pointercancel', end);
      p.classList.remove('dragging'); document.body.classList.remove('bb-dragging');
      if (moved) { const domOrder = panels().map((x) => x.id); L.order = domOrder; save(); relayout(); }
    };
    window.addEventListener('pointermove', onMove); window.addEventListener('pointerup', end); window.addEventListener('pointercancel', end);
  }

  // ---------- Windows dialog ----------
  const dlg = $('windows');
  let editing = null;
  function list() {
    $('wlist').replaceChildren(...L.order.map((id) => {
      const p = $(id); if (!p) return null;
      const off = L.closed.includes(id);
      const li = el('li', { className: off ? 'off' : '' },
        el('input', { type: 'checkbox', checked: !off, title: off ? 'Show' : 'Hide', onchange: (e) => { e.target.checked ? open(id) : close(id); list(); } }),
        el('span', { textContent: title(p) + (p.dataset.custom ? ' (watchlist)' : '') }),
        el('button', { type: 'button', textContent: '▲', title: 'Move up', disabled: off, onclick: () => { move(id, -1); list(); } }),
        el('button', { type: 'button', textContent: '▼', title: 'Move down', disabled: off, onclick: () => { move(id, 1); list(); } }),
        p.dataset.custom ? el('button', { type: 'button', textContent: '✎', title: 'Edit', onclick: () => openManager(id) }) : null,
        p.dataset.custom ? el('button', { type: 'button', textContent: '🗑', title: 'Delete watchlist', onclick: () => { if (confirm('Delete this watchlist window?')) { L.custom = L.custom.filter((c) => c.id !== id); L.order = L.order.filter((x) => x !== id); save(); apply(); list(); } } }) : null);
      li.querySelector('input').setAttribute('aria-label', 'Show ' + title(p));
      return li;
    }));
  }
  function picker(selected) {
    const q = (model && model.quotes) || {}, g = (model && model.groups) || {}, seen = new Set(), box = $('nw-syms');
    box.replaceChildren();
    const names = { indices: 'Indices', futures: 'Futures', sectors: 'Sectors', megacaps: 'Mega-caps', fx: 'Dollar & FX', commodities: 'Commodities', yields: 'Yields', vol: 'Volatility' };
    const groups = Object.keys(g).filter((k) => k !== 'tape' && Array.isArray(g[k]));
    const add = (label, syms) => { const ok = syms.filter((s) => q[s] && !seen.has(s)); if (!ok.length) return; box.append(el('h4', { textContent: label }));
      ok.forEach((s) => { seen.add(s); box.append(el('label', { title: q[s].name || s }, el('input', { type: 'checkbox', value: s, checked: selected.includes(s) }), (q[s].display || s) + ' · ' + (q[s].name || ''))); }); };
    groups.forEach((k) => add(names[k] || k, g[k]));
    add('Other', Object.keys(q));
    if (!box.children.length) box.append(el('p', { className: 'bb-note', textContent: 'Waiting for data… reopen this dialog once quotes have loaded.' }));
  }
  function openManager(editId) {
    editing = editId && L.custom.find((c) => c.id === editId) || null;
    list();
    $('nw-title').value = editing ? editing.title : '';
    picker(editing ? editing.symbols : []);
    dlg.querySelector('legend').textContent = editing ? 'Edit watchlist' : 'Add a watchlist window';
    $('nw-add').textContent = editing ? 'SAVE WATCHLIST' : '+ ADD WATCHLIST';
    if (!dlg.open) dlg.showModal();
    if (editing) $('nw-title').focus();
  }
  $('nw-add').addEventListener('click', () => {
    const syms = [...$('nw-syms').querySelectorAll('input:checked')].map((i) => i.value);
    if (!syms.length) { alert('Pick at least one instrument.'); return; }
    const t = $('nw-title').value.trim() || 'Watchlist';
    let id;
    if (editing) { editing.title = t; editing.symbols = syms; id = editing.id; }
    else { id = 'w-' + Date.now().toString(36); L.custom.push({ id, type: 'watch', title: t, symbols: syms }); L.order.push(id); }
    save(); apply(); editing = null; dlg.close(); flash(id);
  });
  $('w-reset').addEventListener('click', () => {
    if (!confirm('Reset to the default layout? Closed windows reopen; your watchlists are kept at the end.')) return;
    L = { order: [], closed: [], wide: {}, size: {}, custom: L.custom }; save(); apply(); list(); relayout();
  });
  $('btn-windows').addEventListener('click', () => openManager(null));
  // look: Classic (terminal) or Modern (dark cards, stronger change highlights); remembered in this browser
  const lookBtn = $('btn-look'), root = document.documentElement, meta = document.querySelector('meta[name="theme-color"]');
  const showLook = () => { const m = root.classList.contains('theme-modern'); lookBtn.textContent = '◐ LOOK: ' + (m ? 'MODERN' : 'CLASSIC'); if (meta) meta.content = m ? '#0b0f17' : '#000000'; };
  lookBtn.addEventListener('click', () => {
    const m = root.classList.toggle('theme-modern');
    try { localStorage.setItem('mm.theme', m ? 'modern' : 'classic'); } catch (e) { /* storage blocked: applies until reload */ }
    showLook(); relayout(); toast('Look: ' + (m ? 'Modern' : 'Classic'));
  });
  showLook();
  // full screen: whole dashboard (button or F key); iPhone Safari has no Fullscreen API, so say how instead
  const fsEl = () => document.fullscreenElement || document.webkitFullscreenElement;
  const fsBtn = $('btn-full');
  function toggleFull() {
    const d = document.documentElement;
    if (fsEl()) (document.exitFullscreen || document.webkitExitFullscreen).call(document);
    else if (d.requestFullscreen || d.webkitRequestFullscreen) Promise.resolve((d.requestFullscreen || d.webkitRequestFullscreen).call(d)).catch((e) => toast('Full screen was blocked: ' + e.message, true));
    else toast('This browser has no full-screen mode: use Share → Add to Home Screen to run the dashboard full screen.', true);
  }
  const fsLabel = () => { fsBtn.textContent = fsEl() ? '⛶ EXIT FULL SCREEN' : '⛶ FULL SCREEN'; setTimeout(relayout, 100); };
  fsBtn.addEventListener('click', toggleFull);
  document.addEventListener('fullscreenchange', fsLabel); document.addEventListener('webkitfullscreenchange', fsLabel);
  document.addEventListener('keydown', (e) => {
    if ((e.key === 'f' || e.key === 'F') && !e.ctrlKey && !e.metaKey && !e.altKey && !/INPUT|SELECT|TEXTAREA/.test(document.activeElement.tagName) && !document.querySelector('dialog[open]')) toggleFull();
  });
  $('w-copy').addEventListener('click', async () => {
    const link = location.origin + location.pathname + '#layout=' + encode();
    try { await navigator.clipboard.writeText(link); toast('Layout link copied ✓ — open it on another device to use this layout'); }
    catch (e) { prompt('Copy this link and open it on another device:', link); }
  });
  $('w-load').addEventListener('click', () => {
    const c = prompt('Paste a layout link or code:'); if (!c) return;
    try { importCode(c); list(); } catch (e) { toast('That is not a valid layout code.', true); }
  });
  if (/[#&]layout=/.test(location.hash)) {          // layout shared by link
    try { importCode(location.hash); } catch (e) { toast('The layout in this link could not be read.', true); }
    history.replaceState(null, '', location.pathname + location.search);
  }
  document.addEventListener('mm:model', (e) => { model = e.detail; renderCustom(); if (dlg.open && !editing && !$('nw-syms').querySelector('input')) picker([]); });

  apply();
  window.MM_LAYOUT = { apply, open, close };
})();
