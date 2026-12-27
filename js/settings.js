// Settings (stored in this browser) and detection of the bundled local server.
window.MM_API = (() => {
  const KEY = 'mm.settings.v1';
  const settings = () => {
    const s = Object.assign({}, MM_CONFIG.defaults, JSON.parse(localStorage.getItem(KEY) || '{}'));
    if (!s.refreshV2) { if (+s.refreshSec === 60) s.refreshSec = MM_CONFIG.defaults.refreshSec; s.refreshV2 = true; } // old 60 s default → 5 min
    if (!s.refreshV3) { s.refreshMode = +s.refreshSec === 0 ? 'off' : +s.refreshSec === 300 || !s.refreshSec ? 'market' : 'fixed'; s.refreshV3 = true; }
    if (s.keyId || s.secret || s.provider === 'alpaca') { delete s.keyId; delete s.secret; delete s.env; s.provider = 'snapshot'; localStorage.setItem(KEY, JSON.stringify(s)); } // Alpaca removed
    if ('liveProxy' in s) { delete s.liveProxy; localStorage.setItem(KEY, JSON.stringify(s)); } // quote relay URL removed: the local server is the only relay
    return s;
  };
  const save = (s) => localStorage.setItem(KEY, JSON.stringify(s));
  let proxyAvailable = null, proxyCanPull = false, proxyCanLive = false, proxyCanData = false, proxyCanStream = false;
  async function detectProxy() {
    if (location.protocol === 'file:' || /\.github\.io$/.test(location.hostname)) { proxyAvailable = false; return false; }
    try {
      const r = await fetch('proxy/health', { cache: 'no-store' });
      if (r.ok) { const j = await r.json(); proxyAvailable = !!j.ok; proxyCanPull = !!j.pull; proxyCanLive = !!j.live; proxyCanData = !!j.data; proxyCanStream = !!j.stream; return proxyAvailable; }
    } catch (e) { /* not served by the bundled server */ }
    proxyAvailable = false; return false;
  }
  // The LAN server's saved keys, names and yes/no only: { keys: { NAME: true }, keys_editable }. Null without that server.
  async function serverKeys() {
    if (location.protocol === 'file:' || /\.github\.io$/.test(location.hostname)) return null;
    try { const r = await fetch('proxy/health', { cache: 'no-store' }), j = r.ok ? await r.json() : null; return j && j.keys ? j : null; } catch (e) { return null; }
  }
  async function saveServerKeys(change) {
    const r = await fetch('proxy/keys', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(change) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.ok) throw new Error(j.message || 'HTTP ' + r.status);
  }
  return { settings, save, detectProxy, serverKeys, saveServerKeys, get proxyAvailable() { return proxyAvailable; }, get proxyCanPull() { return proxyCanPull; }, get proxyCanLive() { return proxyCanLive; },
    get proxyCanData() { return proxyCanData; }, get proxyCanStream() { return proxyCanStream; } };   // data/stream: the LAN server (server/local.mjs)
})();
