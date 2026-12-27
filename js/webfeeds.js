// Keyed feeds on the website. The GitHub builds hold no provider keys, so the jobs that need one (server/feeds.mjs:
// Finnhub news and earnings, Massive, Alpha Vantage, Eulerpool) run here with the keys saved in this browser (⚙ SETTINGS →
// KEYS & LOGINS). Each key goes only to its own provider. What was fetched and when each job is next due are kept in
// localStorage, so reloading or opening more tabs doesn't spend free-tier calls again. Off on the local servers.
window.MM_WEBFEEDS = (() => {
  const KEY = 'mm.webfeeds.v1', GROUP = 'This browser (your keys)';
  const NAMES = ['FINNHUB_API_KEY', 'MASSIVE_API_KEY', 'ALPHAVANTAGE_API_KEY', 'EULERPOOL_API_KEY'];
  const usable = () => location.protocol !== 'file:' && !MM_API.proxyAvailable;
  const keysOf = (s) => Object.assign({}, s.keys, s.finnhubKey ? { FINNHUB_API_KEY: s.finnhubKey } : null);   // one Finnhub key: stream, news, earnings
  const keys = () => { const k = keysOf(MM_API.settings()); return Object.fromEntries(NAMES.filter((n) => k[n]).map((n) => [n, k[n]])); };
  const load = () => { try { return JSON.parse(localStorage.getItem(KEY) || '{}') || {}; } catch (e) { return {}; } };
  const save = (st) => { try { localStorage.setItem(KEY, JSON.stringify(st)); return true; } catch (e) { return false; } };
  let mod = null;
  const feeds = () => (mod = mod || import(new URL((/\/dist\//.test(location.pathname) ? '../' : './') + 'server/feeds.mjs', location.href).href).catch((e) => { mod = null; throw e; }));

  // What the jobs last fetched, in the local server's /proxy/data format. Null where this doesn't apply.
  async function report() {
    if (!usable()) return null;
    try { return Object.assign((await feeds()).dataReport(load(), GROUP), { web: true }); }
    catch (e) { return { web: true, error: 'could not load the feed code: ' + e.message, sections: {}, feeds: [], generated_at: new Date().toISOString() }; }
  }
  // One tab at a time runs the overdue jobs, one after another; onUpdate is called after each.
  let busy = false;
  async function run(onUpdate) {
    if (!usable() || busy || document.hidden) return;
    busy = true;
    const work = async () => {
      const f = await feeds();
      for (let i = 0; i < NAMES.length + 1; i++) {
        const st = load(), env = keys(), before = JSON.stringify(env);
        const ran = await f.runJobs(env, st, 1, { web: true, save: () => {
          if (JSON.stringify(keys()) !== before) throw new Error('keys changed');
          if (!save(st)) throw new Error('this browser refused to store the data');   // without the record, limits can't be kept
        } });
        if (JSON.stringify(keys()) === before) save(st);   // a key replaced meanwhile: its job starts over with the new one
        if (ran.length) onUpdate();
        if (!ran.length) break;
      }
    };
    try {
      if (navigator.locks) await navigator.locks.request('mm-webfeeds', { ifAvailable: true }, (lock) => (lock ? work() : null));
      else await work();
    } catch (e) { console.warn('keyed feeds:', e.message); }
    busy = false;
  }
  async function keysChanged(before, after) {
    const a = keysOf(before), b = keysOf(after), changed = NAMES.filter((n) => b[n] && a[n] !== b[n]), removed = NAMES.filter((n) => a[n] && !b[n]);
    if (!changed.length && !removed.length) return;
    try { const st = load(); (await feeds()).keysChanged(st, changed, removed); save(st); } catch (e) { /* no feed code: nothing was fetched */ }
  }
  return { NAMES, usable, keysOf, report, run, keysChanged };
})();
