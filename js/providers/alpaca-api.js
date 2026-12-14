// Alpaca REST access. Direct from the browser, or through the bundled local server (/proxy/...).
window.MM_API = (() => {
  const KEY = 'mm.settings.v1';
  const settings = () => {
    const s = Object.assign({}, MM_CONFIG.defaults, JSON.parse(localStorage.getItem(KEY) || '{}'));
    if (!s.refreshV2) { if (+s.refreshSec === 60) s.refreshSec = MM_CONFIG.defaults.refreshSec; s.refreshV2 = true; } // old 60 s default → 5 min
    if (!s.refreshV3) { s.refreshMode = +s.refreshSec === 0 ? 'off' : +s.refreshSec === 300 || !s.refreshSec ? 'market' : 'fixed'; s.refreshV3 = true; }
    return s;
  };
  const save = (s) => localStorage.setItem(KEY, JSON.stringify(s));
  let proxyAvailable = null, proxyHasKeys = false, proxyCanPull = false, proxyCanLive = false;

  async function detectProxy() {
    if (location.protocol === 'file:' || /\.github\.io$/.test(location.hostname)) { proxyAvailable = false; return false; }
    try {
      const r = await fetch('proxy/health', { cache: 'no-store' });
      if (r.ok) { const j = await r.json(); proxyAvailable = !!j.ok; proxyHasKeys = !!j.serverKeys; proxyCanPull = !!j.pull; proxyCanLive = !!j.live; return proxyAvailable; }
    } catch (e) { /* not served by the bundled server */ }
    proxyAvailable = false; return false;
  }
  const useProxy = () => { const s = settings(); return s.mode === 'proxy' || (s.mode === 'auto' && proxyAvailable); };
  const hasCredentials = () => { const s = settings(); return (s.keyId && s.secret) || (useProxy() && proxyHasKeys); };

  async function get(kind, path, params) {
    const s = settings();
    const qs = new URLSearchParams(params || {}).toString();
    const base = useProxy()
      ? (kind === 'data' ? 'proxy/data' : 'proxy/trade')
      : (kind === 'data' ? (s.env === 'sandbox' ? 'https://data.sandbox.alpaca.markets' : 'https://data.alpaca.markets')
        : s.env === 'live' ? 'https://api.alpaca.markets' : s.env === 'sandbox' ? 'https://broker-api.sandbox.alpaca.markets' : 'https://paper-api.alpaca.markets');
    const headers = { Accept: 'application/json' };
    if (s.keyId && s.secret) { headers['APCA-API-KEY-ID'] = s.keyId; headers['APCA-API-SECRET-KEY'] = s.secret; }
    if (useProxy()) headers['X-Alpaca-Env'] = s.env;
    let r;
    try { r = await fetch(`${base}${path}${qs ? '?' + qs : ''}`, { headers, cache: 'no-store' }); }
    catch (e) {
      throw new Error(useProxy() ? 'Local server unreachable.' : 'Network/CORS error calling Alpaca directly. Start the bundled local server (see README) or switch Connection to "Local server".');
    }
    const text = await r.text();
    let body; try { body = JSON.parse(text); } catch (e) { body = { message: text }; }
    if (!r.ok) {
      const what = kind === 'data' ? 'market data' : 'market clock';
      const detail = body && typeof body.message === 'string' && !/^\s*</.test(body.message) ? body.message : r.statusText;
      const err = new Error(
        r.status === 401 ? `Alpaca rejected your API keys (401) for ${what}. Check the key ID and secret in SETTINGS (no spaces), and that the keys haven't been regenerated.`
        : r.status === 403 ? `Alpaca refused ${what} (403): ${detail || 'your data plan may not include this feed'}. Try a different Quote feed in SETTINGS.`
        : r.status === 429 ? 'Alpaca rate limit reached (429). Increase the auto-refresh interval in SETTINGS.'
        : `Alpaca error ${r.status} for ${what}: ${detail}`);
      err.status = r.status; throw err;
    }
    return body;
  }

  const snapshots = async (symbols, feed) => {
    const b = await get('data', '/v2/stocks/snapshots', { symbols: symbols.join(','), feed });
    return b && b.snapshots ? b.snapshots : b;
  };
  async function clock() {
    try { return await get('trade', '/v2/clock'); }
    catch (e) {
      if (e.status !== 401 && e.status !== 403) throw e;
      const s = settings(), other = s.env === 'live' ? 'paper' : 'live';
      save(Object.assign(s, { env: other }));               // try the other account type once
      try { const c = await get('trade', '/v2/clock'); return c; }
      catch (e2) { save(Object.assign(settings(), { env: s.env })); throw e; }
    }
  }
  async function bars(symbols, feed, days) {
    const start = new Date(Date.now() - days * 864e5).toISOString();
    const out = {}; let token = null, pages = 0;
    do {
      const p = { symbols: symbols.join(','), timeframe: '15Min', start, limit: 10000, feed, sort: 'asc' };
      if (token) p.page_token = token;
      const b = await get('data', '/v2/stocks/bars', p);
      Object.entries(b.bars || {}).forEach(([k, v]) => { (out[k] = out[k] || []).push(...v); });
      token = b.next_page_token; pages++;
    } while (token && pages < 5);
    return out;
  }
  return { settings, save, detectProxy, useProxy, hasCredentials, snapshots, clock, bars, get proxyAvailable() { return proxyAvailable; }, get proxyHasKeys() { return proxyHasKeys; }, get proxyCanPull() { return proxyCanPull; }, get proxyCanLive() { return proxyCanLive; } };
})();
