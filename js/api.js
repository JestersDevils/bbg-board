// Alpaca REST access. Direct from the browser, or through the bundled local server (/proxy/...).
window.MM_API = (() => {
  const KEY = 'mm.settings.v1';
  const settings = () => Object.assign({}, MM_CONFIG.defaults, JSON.parse(localStorage.getItem(KEY) || '{}'));
  const save = (s) => localStorage.setItem(KEY, JSON.stringify(s));
  let proxyAvailable = null, proxyHasKeys = false;

  async function detectProxy() {
    if (location.protocol === 'file:') { proxyAvailable = false; return false; }
    try {
      const r = await fetch('proxy/health', { cache: 'no-store' });
      if (r.ok) { const j = await r.json(); proxyAvailable = !!j.ok; proxyHasKeys = !!j.serverKeys; return proxyAvailable; }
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
      : (kind === 'data' ? 'https://data.alpaca.markets' : s.env === 'live' ? 'https://api.alpaca.markets' : 'https://paper-api.alpaca.markets');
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
    if (!r.ok) throw new Error(`Alpaca ${r.status}: ${(body && (body.message || body.msg)) || r.statusText}`);
    return body;
  }

  const snapshots = async (symbols, feed) => {
    const b = await get('data', '/v2/stocks/snapshots', { symbols: symbols.join(','), feed });
    return b && b.snapshots ? b.snapshots : b;
  };
  const clock = () => get('trade', '/v2/clock');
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
  return { settings, save, detectProxy, useProxy, hasCredentials, snapshots, clock, bars, get proxyAvailable() { return proxyAvailable; }, get proxyHasKeys() { return proxyHasKeys; } };
})();
