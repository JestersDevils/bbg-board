// Live data layer: streams prices into the page as they arrive, on top of the periodic snapshot.
//   Coinbase Exchange WebSocket (crypto, no key, tick-by-tick)
//   Finnhub WebSocket (US stocks/ETFs and FX trades; free API key in Settings)
//   Yahoo Finance quotes polled through a small proxy: index futures, cash indices, VIX, DXY/FX,
//   commodity futures, Treasury yields (and US stocks/ETFs when no streaming stock feed is set). The bundled local server provides it (/proxy/live); on the
//   hosted site the built-in Cloudflare Worker (MM_CONFIG.dataWorker, worker/live-proxy.js) does it, and relays the Finnhub stream with its own secret key.
// Each source calls onTick(symbol, {last, time, high, low, volume, open}) with the snapshot's symbol names.
window.MM_LIVE = (() => {
  const st = { sources: {}, sockets: [], timers: [], onTick: null, onStatus: null, symbols: null };
  const setStatus = (k, state, note) => { st.sources[k] = { state, note: note || '', at: Date.now() }; st.onStatus && st.onStatus(st.sources); };
  const tick = (sym, d) => st.onTick && st.onTick(sym, d);

  function ws(key, url, onOpen, onMsg) {
    let sock, retry = 0, refused = 0, closed = false;
    const connect = () => {
      if (closed) return;
      if (refused < 3) setStatus(key, 'connecting');
      try { sock = new WebSocket(url); } catch (e) { setStatus(key, 'error', e.message); return; }
      let opened = false;
      sock.onopen = () => { opened = true; retry = 0; refused = 0; onOpen(sock); };
      sock.onmessage = (ev) => { try { onMsg(JSON.parse(ev.data), sock); } catch (e) { /* ignore malformed frame */ } };
      sock.onerror = () => { if (refused < 3) setStatus(key, 'error', 'connection error'); };
      sock.onclose = () => {
        if (closed) return;
        if (!opened) refused++;
        const stuck = refused >= 3;   // never got in: retry slowly and say why
        if (stuck) setStatus(key, 'error', 'connection refused: check the API key, or close other tabs/devices using it');
        else setStatus(key, 'reconnecting');
        setTimeout(connect, Math.min(stuck ? 300000 : 30000, 1000 * 2 ** retry++));
      };
    };
    connect();
    const h = { close() { closed = true; try { sock && sock.close(); } catch (e) { /* already closed */ } } };
    st.sockets.push(h); return h;
  }

  // ---- Coinbase (crypto) ----
  const CB = ['BTC', 'ETH', 'SOL', 'XRP', 'DOGE', 'ADA', 'LTC', 'LINK', 'AVAX', 'DOT', 'BCH', 'SHIB', 'XLM', 'HBAR', 'SUI', 'UNI'].map((c) => c + '-USD');
  function coinbase() {
    ws('crypto', 'wss://ws-feed.exchange.coinbase.com', (s) => s.send(JSON.stringify({ type: 'subscribe', product_ids: CB, channels: ['ticker'] })), (m) => {
      if (m.type === 'subscriptions') setStatus('crypto', 'live', 'Coinbase');
      if (m.type === 'error') setStatus('crypto', 'error', m.message);
      if (m.type !== 'ticker' || !m.price) return;
      setStatus('crypto', 'live', 'Coinbase');
      tick(m.product_id, { last: +m.price, open: +m.open_24h, high: +m.high_24h, low: +m.low_24h, volume: +m.volume_24h, time: m.time || new Date().toISOString(), src: 'Coinbase' });
    });
  }

  // ---- Finnhub (stocks/ETFs + FX) ----
  const FH_FX = { 'EURUSD=X': 'OANDA:EUR_USD', 'GBPUSD=X': 'OANDA:GBP_USD', 'JPY=X': 'OANDA:USD_JPY', 'CAD=X': 'OANDA:USD_CAD', 'CHF=X': 'OANDA:USD_CHF', 'MXN=X': 'OANDA:USD_MXN', 'CNY=X': 'OANDA:USD_CNH' };
  // url: Finnhub directly (own key in Settings) or the Cloudflare Worker's /stream, which adds its FINNHUB_API_KEY secret
  function finnhub(url, stocks, via) {
    const map = {}; stocks.slice(0, 40).forEach((s) => { map[s] = s; }); Object.entries(FH_FX).forEach(([y, f]) => { map[f] = y; });
    ws('stocks', url, (s) => {
      Object.keys(map).forEach((sym) => s.send(JSON.stringify({ type: 'subscribe', symbol: sym })));
      setStatus('stocks', 'live', 'Finnhub' + via + ' (waiting for trades)');
    }, (m) => {
      if (m.type === 'error') return setStatus('stocks', 'error', 'Finnhub: ' + (m.msg || 'error'));
      if (m.type !== 'trade') return;
      const last = {};
      (m.data || []).forEach((t) => { if (!last[t.s] || t.t >= last[t.s].t) last[t.s] = t; });
      Object.values(last).forEach((t) => { const y = map[t.s]; if (y) tick(y, { last: +t.p, time: new Date(t.t).toISOString(), src: 'Finnhub' }); });
      setStatus('stocks', 'live', 'Finnhub' + via);
    });
  }

  // ---- Yahoo via proxy (futures, indices, VIX, FX, commodities, yields) ----
  function yahooPoll(base, symbols, sec) {
    const b = base.replace(/\/+$/, ''), url = /\/live$/.test(b) ? b : b + '/live';
    let busy = false;
    const run = async () => {
      if (busy || document.hidden) return; busy = true;
      try {
        const list = symbols(), chunks = [];
        for (let i = 0; i < list.length; i += 40) chunks.push(list.slice(i, i + 40));   // Cloudflare free: <50 lookups/request
        const res = await Promise.all(chunks.map(async (c) => {
          const r = await fetch(url + (url.includes('?') ? '&' : '?') + 'symbols=' + encodeURIComponent(c.join(',')), { cache: 'no-store' });
          if (!r.ok) throw new Error('HTTP ' + r.status);
          return r.json();
        }));
        const q = Object.assign({}, ...res.map((j) => j.quotes || {}));
        const srcs = [...new Set(res.flatMap((j) => (j.source || 'Yahoo').split(' + ')))].join(' + ');
        const iterr = res.map((j) => j.errors && j.errors.itick).find(Boolean);
        let n = 0;
        Object.entries(q).forEach(([sym, d]) => { if (d && d.last != null) { n++; tick(sym, Object.assign({ src: 'Yahoo' }, d)); } });
        setStatus('markets', n ? (iterr ? 'connecting' : 'live') : 'error', n ? `${srcs} via relay · every ${sec}s` + (iterr ? ` · iTick: ${iterr.slice(0, 80)}` : '') : 'relay returned no quotes');
      } catch (e) { setStatus('markets', 'error', 'live proxy: ' + e.message); }
      busy = false;
    };
    setStatus('markets', 'connecting'); run();
    st.timers.push(setInterval(run, sec * 1000));
  }

  function stop() { st.sockets.forEach((h) => h.close()); st.timers.forEach(clearInterval); st.sockets = []; st.timers = []; st.sources = {}; st.onStatus && st.onStatus(st.sources); }

  // opts: { model, settings, proxyBase, streamBase, streamVia, pollSec, onTick, onStatus }
  function start(o) {
    stop();
    st.onTick = o.onTick; st.onStatus = o.onStatus;
    const s = o.settings, g = (o.model && o.model.groups) || {}, q = (o.model && o.model.quotes) || {};
    if (s.liveCrypto !== false) coinbase();
    const stocks = [...new Set([...(g.megacaps || []), ...(g.sectors || []), ...(g.indices || []), ...(g.fx || []), ...(g.commodities || [])])].filter((x) => /^[A-Z][A-Z.]{0,5}$/.test(x) && q[x]);
    if (s.finnhubKey) finnhub('wss://ws.finnhub.io?token=' + encodeURIComponent(s.finnhubKey), stocks, '');
    else if (o.streamBase) finnhub(o.streamBase.replace(/^http/, 'ws').replace(/\/+$/, '') + '/stream', stocks, o.streamVia || ' via Worker');
    if (o.proxyBase) {
      // whenever the stock stream is not up (no key, or refused), the relay polls the stocks/ETFs too
      const pick = () => {
        const streaming = st.sources.stocks && st.sources.stocks.state === 'live';
        const ys = ['futures', 'indices', 'vol', 'fx', 'commodities', 'yields'].concat(streaming ? [] : ['megacaps', 'sectors']).flatMap((k) => g[k] || []);
        return [...new Set(ys)].slice(0, 120);
      };
      if (pick().length) yahooPoll(o.proxyBase, pick, Math.max(5, +s.livePollSec || o.pollSec || 15));
    }
  }
  return { start, stop, get sources() { return st.sources; } };
})();
