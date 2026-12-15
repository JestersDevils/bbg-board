// Runs the Cloudflare Worker (worker/live-proxy.js) outside Cloudflare: every data job once, with an in-memory KV,
// then prints a summary of GET /data. Used by .github/workflows/worker-check.yml to test the Worker against the real
// sources with the repository secrets. Prints counts and short samples only, never a key.
import worker from '../worker/live-proxy.js';

const store = new Map();
const kv = { get: async (k, t) => (store.has(k) ? (t === 'json' ? JSON.parse(store.get(k)) : store.get(k)) : null), put: async (k, v) => { store.set(k, v); } };
const env = { ITICK_KV: kv, DATA_TASKS_PER_RUN: '20' };
for (const k of ['ITICK_API_KEY', 'FINNHUB_API_KEY', 'MASSIVE_API_KEY', 'ALPHAVANTAGE_API_KEY', 'EULERPOOL_API_KEY']) if (process.env[k]) env[k] = process.env[k];
const waits = [];
const t0 = Date.now();
await worker.scheduled({}, env, { waitUntil: (p) => waits.push(p) });
await Promise.all(waits);
console.log(`scheduled run: ${((Date.now() - t0) / 1000).toFixed(1)} s, state ${(store.get('state') || '').length} bytes`);
const res = await worker.fetch(new Request('https://worker.example/data', { headers: { Origin: 'https://jestersdevils.github.io' } }), env, {});
const j = await res.json();
for (const f of j.feeds) console.log(`feed ${f.id}: ${f.ok === null ? 'off' : f.ok ? 'ok' : 'FAIL'} - ${f.detail}`);
const s = j.sections;
const n = s.news && s.news.data;
if (n) console.log('news:', n.length, 'items; by source', JSON.stringify(Object.entries(n.reduce((a, x) => ((a[x.source] = (a[x.source] || 0) + 1), a), {})).slice(0, 14)), '; newest', n[0] && n[0].time, n[0] && n[0].title.slice(0, 70));
if (s.ff) console.log('ff:', s.ff.data.length, 'events, sample', JSON.stringify(s.ff.data.find((e) => e.country === 'USD')));
if (s.fedwatch) { const f = s.fedwatch.data; console.log('fedwatch: effr', f.effr, f.range, 'meetings', f.meetings.map((m) => `${m.date} cut ${m.p_cut} hold ${m.p_hold} hike ${m.p_hike}`).join('; ')); }
if (s.treasury) console.log('treasury:', s.treasury.data.date, s.treasury.data.points.map((p) => `${p.tenor} ${p.y}`).join(' '));
if (s.massive_economy) console.log('massive: funding rows', s.massive_economy.data.funding.rows.length, 'economy', s.massive_economy.data.economy.length, 'last move', JSON.stringify(s.massive_economy.data.funding.last_move));
if (s.indicators) console.log('indicators:', s.indicators.data.items.map((i) => `${i.name}=${i.value}${i.unit} (${i.src})`).join('; '));
if (s.cds) { const c = s.cds.data; console.log('cds: sovereign', c.sovereign.map((x) => `${x.code} ${x.value_bp} 1w ${x.chg_1w_bp} 1m ${x.chg_1m_bp}`).join(', '));
  console.log('cds: spreads', c.spreads.map((x) => `${x.name.slice(0, 28)} ${x.value_bp}`).join(', '));
  console.log('cds: default probs', ((c.default_probabilities || {}).rows || []).map((x) => `${x.bucket} ${JSON.stringify(x.horizons)}`).join(', ')); }
const leak = ['ITICK_API_KEY', 'FINNHUB_API_KEY', 'MASSIVE_API_KEY', 'ALPHAVANTAGE_API_KEY', 'EULERPOOL_API_KEY'].filter((k) => env[k] && JSON.stringify(j).includes(env[k]));
console.log(leak.length ? 'KEY LEAK in /data: ' + leak.join(', ') : 'no key appears in /data');
const q = await (await worker.fetch(new Request('https://worker.example/?symbols=ES=F,NQ=F,YM=F,RTY=F,CL=F,%5EVIX'), env, {})).json();
console.log('live quotes:', JSON.stringify(Object.fromEntries(Object.entries(q.quotes).map(([k, v]) => [k, `${v.last} ${v.src}`]))), 'errors:', JSON.stringify(q.errors));
if (leak.length) process.exit(1);
