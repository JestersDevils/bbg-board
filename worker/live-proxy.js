// Cloudflare Worker (free plan) that gives the hosted app live quotes for futures, indices, VIX, DXY, FX,
// commodities, yields and stocks. Browsers can't call these sources directly (no CORS, or the key must stay
// secret), so this relays them. Setup: see "Cloudflare Worker setup" in the README.
//
// Sources:
//   iTick (itick.org): real-time quotes, used first. Needs the secret ITICK_API_KEY (Worker → Settings →
//     Variables and Secrets). Free plan: 5 calls a minute, so the Worker fetches all iTick quotes at most once per
//     ITICK_REFRESH_SEC (default 60) and serves every screen from that cached copy.
//   Yahoo Finance chart API: everything iTick doesn't cover or didn't return.
//
// Optional plain-text variables: ITICK_HOST (default https://api-free.itick.org; use https://api.itick.org on a
// paid plan), ITICK_REFRESH_SEC (default 60; e.g. 5 on a paid plan).

const ALLOW_ORIGINS = ['https://jestersdevils.github.io', 'http://localhost:8080'];   // add your own if you host elsewhere

// [type, region, {app symbol: iTick code}] -- one iTick call each, most important first (free plan: 5 a minute)
const ITICK_BATCHES = [
  ['future', 'US', { 'ES=F': 'ES', 'NQ=F': 'NQ', 'YM=F': 'YM', 'RTY=F': 'RTY', 'CL=F': 'CL', 'GC=F': 'GC', 'NG=F': 'NG', 'HG=F': 'HG', 'SI=F': 'SI', 'ZN=F': 'ZN' }],
  ['indices', 'GB', { '^GSPC': 'SPX', '^NDX': 'NDX', '^DJI': 'DJI', '^RUT': 'RUT', '^VIX': 'VIX', 'DX-Y.NYB': 'DXY' }],
  ['forex', 'GB', { 'EURUSD=X': 'EURUSD', 'JPY=X': 'USDJPY', 'GBPUSD=X': 'GBPUSD', 'CAD=X': 'USDCAD', 'CHF=X': 'USDCHF', 'CNY=X': 'USDCNY', 'MXN=X': 'USDMXN', 'AUDUSD=X': 'AUDUSD' }],
  ['stock', 'US', { AAPL: 'AAPL', MSFT: 'MSFT', NVDA: 'NVDA', AMZN: 'AMZN', GOOGL: 'GOOGL', META: 'META', AVGO: 'AVGO', TSLA: 'TSLA' }],
  ['future', 'US', { 'ZB=F': 'ZB', 'RB=F': 'RB', 'HO=F': 'HO', 'PL=F': 'PL', 'ZC=F': 'ZC', 'ZW=F': 'ZW', 'ZS=F': 'ZS', 'BZ=F': 'BZ' }],
];

const num = (v) => { const x = Number(v); return Number.isFinite(x) && x !== 0 ? x : null; };

async function itickAll(env, ctx) {
  const refresh = Math.max(5, Number(env.ITICK_REFRESH_SEC) || 60);
  const cache = caches.default, ck = new Request('https://itick-cache.internal/quotes-v1');
  const hit = await cache.match(ck);
  if (hit) { const j = await hit.json(); if (Date.now() - j.at < refresh * 1000) return j; }
  const host = (env.ITICK_HOST || 'https://api-free.itick.org').replace(/\/+$/, '');
  const quotes = {}, errors = [];
  await Promise.all(ITICK_BATCHES.map(async ([type, region, map]) => {
    try {
      const r = await fetch(`${host}/${type}/quotes?region=${region}&codes=${Object.values(map).join(',')}`, { headers: { accept: 'application/json', token: env.ITICK_API_KEY } });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || (j.code !== 0 && j.code !== undefined)) throw new Error(`HTTP ${r.status} ${(j.msg || j.message || '').toString().slice(0, 80)}`);
      const data = j.data || {};
      for (const [sym, code] of Object.entries(map)) {
        const d = data[code]; if (!d || !num(d.ld) || !num(d.t)) continue;
        const t = num(d.t) > 1e11 ? num(d.t) : num(d.t) * 1000;
        quotes[sym] = { last: num(d.ld), time: new Date(t).toISOString(), open: num(d.o), high: num(d.h), low: num(d.l), prev_close: num(d.p), src: 'iTick' };
      }
    } catch (e) { errors.push(`${type}: ${e.message}`); }
  }));
  const out = { at: Date.now(), quotes, errors };
  ctx.waitUntil(cache.put(ck, new Response(JSON.stringify(out), { headers: { 'Cache-Control': 'max-age=3600' } })));
  return out;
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
  async fetch(req, env, ctx) {
    const origin = req.headers.get('Origin') || '';
    const cors = { 'Access-Control-Allow-Origin': ALLOW_ORIGINS.includes(origin) ? origin : ALLOW_ORIGINS[0], Vary: 'Origin', 'Cache-Control': 'no-store', 'Content-Type': 'application/json' };
    if (req.method === 'OPTIONS') return new Response(null, { headers: cors });
    const u = new URL(req.url);
    const syms = [...new Set((u.searchParams.get('symbols') || '').split(',').map((s) => s.trim()).filter((s) => /^[\w^=.\-]{1,20}$/.test(s)))].slice(0, 120);
    const quotes = {}, errors = {}, sources = [];
    let it = null;
    if (env.ITICK_API_KEY) {
      try { it = await itickAll(env, ctx); sources.push('iTick'); if (it.errors.length) errors.itick = it.errors.join('; '); }
      catch (e) { errors.itick = e.message; }
    }
    const rest = syms.filter((s) => !(it && it.quotes[s]));
    syms.forEach((s) => { if (it && it.quotes[s]) quotes[s] = it.quotes[s]; });
    const yq = rest.slice(0, 40);                         // free plan: at most 50 outbound requests per call
    if (yq.length) sources.push('Yahoo');
    await Promise.all(yq.map((s) => yahoo(s).then((q) => { quotes[s] = q; }, (e) => { errors[s] = e.message; })));
    return new Response(JSON.stringify({ quotes, errors, source: sources.join(' + ') || 'none', itick_age_s: it ? Math.round((Date.now() - it.at) / 1000) : null }), { headers: cors });
  },
};
