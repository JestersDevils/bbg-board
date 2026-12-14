// Optional Cloudflare Worker (free plan) that gives the hosted app live quotes for futures, indices, VIX,
// FX, commodities and yields. Browsers can't read Yahoo Finance directly (no CORS), so this relays it.
//
// Deploy: dash.cloudflare.com → Workers & Pages → Create → "Hello World" worker → Edit code → paste this file →
// Deploy. Copy the worker URL (https://<name>.<you>.workers.dev) into the app: ⚙ SETTINGS → "Live quote proxy URL".
// Free plan: 100,000 requests/day; the app makes one request per poll (default every 15 s per open screen).
// Note: Yahoo may rate-limit or refuse requests from cloud servers; the app falls back to the snapshot if so.

const ALLOW_ORIGINS = ['https://jestersdevils.github.io', 'http://localhost:8080'];   // add your own if you host elsewhere

async function quote(sym) {
  const r = await fetch('https://query1.finance.yahoo.com/v8/finance/chart/' + encodeURIComponent(sym) + '?interval=1m&range=1d&includePrePost=true',
    { headers: { 'User-Agent': 'Mozilla/5.0 (markets-monitor)', Accept: 'application/json' }, cf: { cacheTtl: 5, cacheEverything: true } });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  const x = (await r.json()).chart.result[0], m = x.meta || {}, ts = x.timestamp || [], cl = ((x.indicators || {}).quote || [{}])[0].close || [];
  let last = m.regularMarketPrice, t = m.regularMarketTime;
  for (let k = cl.length - 1; k >= 0; k--) if (cl[k] != null) { if (t == null || ts[k] > t) { last = cl[k]; t = ts[k]; } break; }
  return { last, time: t ? new Date(t * 1000).toISOString() : null, high: m.regularMarketDayHigh, low: m.regularMarketDayLow, prev_close: m.chartPreviousClose || m.previousClose };
}

export default {
  async fetch(req) {
    const origin = req.headers.get('Origin') || '';
    const cors = { 'Access-Control-Allow-Origin': ALLOW_ORIGINS.includes(origin) ? origin : ALLOW_ORIGINS[0], Vary: 'Origin', 'Cache-Control': 'no-store', 'Content-Type': 'application/json' };
    if (req.method === 'OPTIONS') return new Response(null, { headers: cors });
    const u = new URL(req.url);
    const syms = [...new Set((u.searchParams.get('symbols') || '').split(',').map((s) => s.trim()).filter((s) => /^[\w^=.\-]{1,20}$/.test(s)))].slice(0, 45);   // free plan: 50 outbound requests per call
    const quotes = {}, errors = {};
    await Promise.all(syms.map((s) => quote(s).then((q) => { quotes[s] = q; }, (e) => { errors[s] = e.message; })));
    return new Response(JSON.stringify({ quotes, errors, source: 'Yahoo Finance chart API' }), { headers: cors });
  },
};
