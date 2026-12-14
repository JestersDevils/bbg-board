// Cloudflare Worker (free plan) that gives the hosted app live quotes for futures, indices, VIX, DXY, FX,
// commodities, yields and stocks. Browsers can't call these sources directly (no CORS, or the key must stay
// secret), so this relays them. Setup: see "Cloudflare Worker setup" in the README.
//
// Sources:
//   iTick (itick.org): real-time quotes, used first for the symbols it refreshes. Needs the secret ITICK_API_KEY,
//     a KV namespace bound as ITICK_KV and a cron trigger "*/2 * * * *" (docs/cloudflare-worker-setup.md).
//   Yahoo Finance chart API: everything iTick doesn't cover or didn't return.
//
// Optional plain-text variables: ITICK_HOST (default https://api-free.itick.org; https://api.itick.org on a paid
// plan), ITICK_SYMBOLS (comma-separated app symbols, e.g. ES=F,NQ=F,YM=F,RTY=F,CL=F,GC=F), ITICK_CALLS (calls per
// round, default 5) and ITICK_GAP_MS (pause between calls, default 2500).

const ALLOW_ORIGINS = ['https://jestersdevils.github.io', 'http://localhost:8080'];   // add your own if you host elsewhere

// App symbol -> [type, region, iTick code]. The free plan allows single-instrument quotes only, 5 calls a minute.
const ITICK = {
  'ES=F': ['future', 'US', 'ES'], 'NQ=F': ['future', 'US', 'NQ'], 'YM=F': ['future', 'US', 'YM'], 'RTY=F': ['future', 'US', 'RTY'],
  'CL=F': ['future', 'US', 'CL'], 'GC=F': ['future', 'US', 'GC'], 'NG=F': ['future', 'US', 'NG'], 'HG=F': ['future', 'US', 'HG'],
  'SI=F': ['future', 'US', 'SI'], 'ZN=F': ['future', 'US', 'ZN'], 'ZB=F': ['future', 'US', 'ZB'], 'RB=F': ['future', 'US', 'RB'],
  'HO=F': ['future', 'US', 'HO'], 'PL=F': ['future', 'US', 'PL'], 'ZC=F': ['future', 'US', 'ZC'], 'ZW=F': ['future', 'US', 'ZW'], 'ZS=F': ['future', 'US', 'ZS'],
  'EURUSD=X': ['forex', 'GB', 'EURUSD'], 'JPY=X': ['forex', 'GB', 'USDJPY'], 'GBPUSD=X': ['forex', 'GB', 'GBPUSD'], 'CAD=X': ['forex', 'GB', 'USDCAD'],
  'CHF=X': ['forex', 'GB', 'USDCHF'], 'AUDUSD=X': ['forex', 'GB', 'AUDUSD'],
  AAPL: ['stock', 'US', 'AAPL'], MSFT: ['stock', 'US', 'MSFT'], NVDA: ['stock', 'US', 'NVDA'], AMZN: ['stock', 'US', 'AMZN'],
  GOOGL: ['stock', 'US', 'GOOGL'], META: ['stock', 'US', 'META'], AVGO: ['stock', 'US', 'AVGO'], TSLA: ['stock', 'US', 'TSLA'],
};
const ITICK_DEFAULT = ['ES=F', 'NQ=F', 'YM=F', 'RTY=F', 'CL=F'];

const num = (v) => { const x = Number(v); return Number.isFinite(x) && x !== 0 ? x : null; };

// iTick refresh. Cloudflare runs many copies of a Worker and its Cache API does nothing on *.workers.dev, so
// iTick is called only from a scheduled (cron) run: up to ITICK_CALLS quotes, one at a time, ITICK_GAP_MS apart,
// saved to the KV namespace bound as ITICK_KV, which every request reads. Cron every 2 minutes = 720 KV writes a day
// (free limit 1,000). Without a KV binding the Worker falls back to calling iTick itself (less reliable).
const itickList = (env) => (env.ITICK_SYMBOLS ? env.ITICK_SYMBOLS.split(',').map((s) => s.trim()) : ITICK_DEFAULT).filter((s) => ITICK[s]);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MEM = { st: null, readAt: 0, inflight: null };

async function itickRound(env, st) {
  st = st || { at: 0, quotes: {}, fetched: {}, errors: [] };
  const calls = Math.max(1, Number(env.ITICK_CALLS) || 5), gap = Number(env.ITICK_GAP_MS) || 2500;
  const host = (env.ITICK_HOST || 'https://api-free.itick.org').replace(/\/+$/, '');
  const due = itickList(env).sort((a, b) => (st.fetched[a] || 0) - (st.fetched[b] || 0)).slice(0, calls);   // oldest first
  st.errors = []; st.at = Date.now();
  for (const [i, sym] of due.entries()) {
    if (i) await sleep(gap);
    const [type, region, code] = ITICK[sym];
    try {
      const r = await fetch(`${host}/${type}/quote?region=${region}&code=${code}`, { headers: { accept: 'application/json', token: env.ITICK_API_KEY } });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || (j.code !== 0 && j.code !== undefined)) throw new Error(`HTTP ${r.status} ${(j.msg || j.message || '').toString().slice(0, 80)}`);
      const d = j.data || {};
      st.fetched[sym] = Date.now();
      if (!num(d.ld) || !num(d.t)) continue;
      const t = num(d.t) > 1e11 ? num(d.t) : num(d.t) * 1000;
      st.quotes[sym] = { last: num(d.ld), time: new Date(t).toISOString(), open: num(d.o), high: num(d.h), low: num(d.l), prev_close: num(d.p), src: 'iTick' };
    } catch (e) {
      st.errors.push(`${code}: ${e.message}`);
      if (/429/.test(e.message)) break;                    // rate limited: stop this round
    }
  }
  return st;
}

async function itickState(env) {
  if (env.ITICK_KV) {                                      // normal path: read what the scheduled run saved
    if (MEM.st && Date.now() - MEM.readAt < 10000) return MEM.st;
    MEM.st = (await env.ITICK_KV.get('itick', 'json')) || { at: 0, quotes: {}, fetched: {}, errors: ['no scheduled run yet: add the cron trigger'] };
    MEM.readAt = Date.now();
    return MEM.st;
  }
  const refresh = Math.max(30, Number(env.ITICK_REFRESH_SEC) || 120);   // fallback without KV
  if (MEM.inflight) { await MEM.inflight; return MEM.st; }
  if (MEM.st && Date.now() - MEM.st.at < refresh * 1000) return MEM.st;
  MEM.inflight = itickRound(env, MEM.st).then((st) => { MEM.st = st; }).finally(() => { MEM.inflight = null; });
  await MEM.inflight;
  return MEM.st;
}

async function yahoo(sym) {
  const r = await fetch('https://query1.finance.yahoo.com/v8/finance/chart/' + encodeURIComponent(sym) + '?interval=1m&range=1d&includePrePost=true',
    { headers: { 'User-Agent': 'Mozilla/5.0 (markets-monitor)', Accept: 'application/json' }, cf: { cacheTtl: 5, cacheEverything: true } });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  const x = (await r.json()).chart.result[0], m = x.meta || {}, ts = x.timestamp || [], cl = ((x.indicators || {}).quote || [{}])[0].close || [];
  let last = m.regularMarketPrice, t = m.regularMarketTime;
  for (let k = cl.length - 1; k >= 0; k--) if (cl[k] != null) { if (t == null || ts[k] > t) { last = cl[k]; t = ts[k]; } break; }
  return { last, time: t ? new Date(t * 1000).toISOString() : null, high: m.regularMarketDayHigh, low: m.regularMarketDayLow, prev_close: m.chartPreviousClose || m.previousClose, src: 'Yahoo' };
}

export default {
  async scheduled(event, env, ctx) {
    if (!env.ITICK_API_KEY || !env.ITICK_KV) return;
    ctx.waitUntil((async () => {
      const st = await itickRound(env, await env.ITICK_KV.get('itick', 'json'));
      await env.ITICK_KV.put('itick', JSON.stringify(st));
    })());
  },

  async fetch(req, env, ctx) {
    const origin = req.headers.get('Origin') || '';
    const cors = { 'Access-Control-Allow-Origin': ALLOW_ORIGINS.includes(origin) ? origin : ALLOW_ORIGINS[0], Vary: 'Origin', 'Cache-Control': 'no-store', 'Content-Type': 'application/json' };
    if (req.method === 'OPTIONS') return new Response(null, { headers: cors });
    const u = new URL(req.url);
    const syms = [...new Set((u.searchParams.get('symbols') || '').split(',').map((s) => s.trim()).filter((s) => /^[\w^=.\-]{1,20}$/.test(s)))].slice(0, 120);
    const quotes = {}, errors = {}, sources = [];
    let it = null;
    if (env.ITICK_API_KEY && syms.some((s) => itickList(env).includes(s))) {
      try { it = await itickState(env); sources.push('iTick'); if (it.errors.length) errors.itick = it.errors.join('; '); }
      catch (e) { errors.itick = e.message; }
    }
    const fresh = (s) => it && it.quotes[s] && Date.now() - (it.fetched[s] || 0) < 15 * 60000;   // stale iTick -> Yahoo
    const rest = syms.filter((s) => !fresh(s));
    syms.forEach((s) => { if (fresh(s)) quotes[s] = it.quotes[s]; });
    const yq = rest.slice(0, 40);                         // free plan: at most 50 outbound requests per call
    if (yq.length) sources.push('Yahoo');
    await Promise.all(yq.map((s) => yahoo(s).then((q) => { quotes[s] = q; }, (e) => { errors[s] = e.message; })));
    return new Response(JSON.stringify({ quotes, errors, source: sources.join(' + ') || 'none', itick_round_age_s: it && it.at ? Math.round((Date.now() - it.at) / 1000) : null, itick_mode: env.ITICK_KV ? 'scheduled + KV' : 'in-request (add KV + cron for reliability)' }), { headers: cors });
  },
};
