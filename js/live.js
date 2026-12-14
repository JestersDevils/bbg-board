// Live data layer: streams prices into the page as they arrive, on top of the periodic snapshot.
//   Coinbase Exchange WebSocket (crypto, no key, tick-by-tick)
//   Finnhub WebSocket (US stocks/ETFs and FX trades; free API key in Settings)
//   Alpaca WebSocket (US stocks/ETFs, IEX feed; free account keys in Settings)
//   Yahoo Finance quotes polled through a small proxy: index futures, cash indices, VIX, DXY/FX,
//   commodity futures, Treasury yields (and US stocks/ETFs when no streaming stock feed is set). The bundled local server provides it (/proxy/live); on the
//   hosted site you can deploy worker/live-proxy.js (Cloudflare Workers, free) and paste its URL in Settings.
// Each source calls onTick(symbol, {last, time, high, low, volume, open}) with the snapshot's symbol names.
window.MM_LIVE = (() => {
  const st = { sources: {}, sockets: [], timers: [], onTick: null, onStatus: null, symbols: null };
  const setStatus = (k, state, note) => { st.sources[k] = { state, note: note || '', at: Date.now() }; st.onStatus && st.onStatus(st.sources); };
  const tick = (sym, d) => st.onTick && st.onTick(sym, d);

  function ws(key, url, onOpen, onMsg) {
    let sock, retry = 0, closed = false;
    const connect = () => {
      if (closed) return;
      setStatus(key, 'connecting');
      try { sock = new WebSocket(url); } catch (e) { setStatus(key, 'error', e.message); return; }
      sock.onopen = () => { retry = 0; onOpen(sock); };
      sock.onmessage = (ev) => { try { onMsg(JSON.parse(ev.data), sock); } catch (e) { /* ignore malformed frame */ } };
      sock.onerror = () => setStatus(key, 'error', 'connection error');
      sock.onclose = () => { if (closed) return; setStatus(key, 'reconnecting'); setTimeout(connect, Math.min(30000, 1000 * 2 ** retry++)); };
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
  function finnhub(token, stocks) {
    const map = {}; stocks.slice(0, 40).forEach((s) => { map[s] = s; }); Object.entries(FH_FX).forEach(([y, f]) => { map[f] = y; });
    ws('stocks', 'wss://ws.finnhub.io?token=' + encodeURIComponent(token), (s) => {
      Object.keys(map).forEach((sym) => s.send(JSON.stringify({ type: 'subscribe', symbol: sym })));
      setStatus('stocks', 'live', 'Finnhub (waiting for trades)');
    }, (m) => {
      if (m.type === 'error') return setStatus('stocks', 'error', 'Finnhub: ' + (m.msg || 'error'));
      if (m.type !== 'trade') return;
      const last = {};
      (m.data || []).forEach((t) => { if (!last[t.s] || t.t >= last[t.s].t) last[t.s] = t; });
      Object.values(last).forEach((t) => { const y = map[t.s]; if (y) tick(y, { last: +t.p, time: new Date(t.t).toISOString(), src: 'Finnhub' }); });
      setStatus('stocks', 'live', 'Finnhub');
    });
  }

  // ---- Alpaca (stocks/ETFs, IEX) ----
  function alpaca(keyId, secret, stocks, env) {
    const syms = stocks.slice(0, 30);                     // free plan: 30 symbols, 1 connection
    ws('stocks', env === 'sandbox' ? 'wss://stream.data.sandbox.alpaca.markets/v2/iex' : 'wss://stream.data.alpaca.markets/v2/iex', () => {}, (msgs, s) => {
      (Array.isArray(msgs) ? msgs : [msgs]).forEach((m) => {
        if (m.T === 'success' && m.msg === 'connected') s.send(JSON.stringify({ action: 'auth', key: keyId, secret }));
        else if (m.T === 'success' && m.msg === 'authenticated') { s.send(JSON.stringify({ action: 'subscribe', trades: syms })); setStatus('stocks', 'live', 'Alpaca IEX (waiting for trades)'); }
        else if (m.T === 'error') setStatus('stocks', 'error', 'Alpaca: ' + m.msg);
        else if (m.T === 't') { tick(m.S, { last: +m.p, time: m.t, src: 'Alpaca IEX' }); setStatus('stocks', 'live', 'Alpaca IEX'); }
      });
    });
  }

  // ---- Yahoo via proxy (futures, indices, VIX, FX, commodities, yields) ----
  function yahooPoll(base, symbols, sec) {
    const b = base.replace(/\/+$/, ''), url = /\/live$/.test(b) ? b : b + '/live';
    let busy = false;
    const chunks = []; for (let i = 0; i < symbols.length; i += 40) chunks.push(symbols.slice(i, i + 40));   // Cloudflare free: <50 lookups/request
    const run = async () => {
      if (busy || document.hidden) return; busy = true;
      try {
        const res = await Promise.all(chunks.map(async (c) => {
          const r = await fetch(url + (url.includes('?') ? '&' : '?') + 'symbols=' + encodeURIComponent(c.join(',')), { cache: 'no-store' });
          if (!r.ok) throw new Error('HTTP ' + r.status);
          return r.json();
        }));
        const q = Object.assign({}, ...res.map((j) => j.quotes || {}));
        let n = 0;
        Object.entries(q).forEach(([sym, d]) => { if (d && d.last != null) { n++; tick(sym, Object.assign({ src: 'Yahoo' }, d)); } });
        setStatus('markets', n ? 'live' : 'error', n ? `Yahoo via proxy · every ${sec}s` : 'proxy returned no quotes');
      } catch (e) { setStatus('markets', 'error', 'live proxy: ' + e.message); }
      busy = false;
    };
    setStatus('markets', 'connecting'); run();
    st.timers.push(setInterval(run, sec * 1000));
  }

  function stop() { st.sockets.forEach((h) => h.close()); st.timers.forEach(clearInterval); st.sockets = []; st.timers = []; st.sources = {}; st.onStatus && st.onStatus(st.sources); }

  // opts: { model, settings, proxyBase, onTick, onStatus }
  function start(o) {
    stop();
    st.onTick = o.onTick; st.onStatus = o.onStatus;
    const s = o.settings, g = (o.model && o.model.groups) || {}, q = (o.model && o.model.quotes) || {};
    if (s.liveCrypto !== false) coinbase();
    const stocks = [...new Set([...(g.megacaps || []), ...(g.sectors || []), ...(g.indices || []), ...(g.fx || []), ...(g.commodities || [])])].filter((x) => /^[A-Z][A-Z.]{0,5}$/.test(x) && q[x]);
    if (s.finnhubKey) finnhub(s.finnhubKey, stocks);
    else if (s.keyId && s.secret) alpaca(s.keyId, s.secret, stocks, s.env);
    if (o.proxyBase) {
      // without a streaming stock feed, the relay also polls the stocks/ETFs (Yahoo's US stock quotes are real time)
      const ys = ['futures', 'indices', 'vol', 'fx', 'commodities', 'yields'].concat(s.finnhubKey || (s.keyId && s.secret) ? [] : ['megacaps', 'sectors']).flatMap((k) => g[k] || []);
      if (ys.length) yahooPoll(o.proxyBase, [...new Set(ys)].slice(0, 120), Math.max(5, +s.livePollSec || 15));
    }
  }
  return { start, stop, get sources() { return st.sources; } };
})();
