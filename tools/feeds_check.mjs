// Runs every data job of the local server (server/feeds.mjs) once and prints a summary. Used by
// .github/workflows/feeds-check.yml to test them against the real sources. Keys are optional (environment variables).
// Prints counts and short samples only, never a key.
import * as feeds from '../server/feeds.mjs';

const KEYS = ['FINNHUB_API_KEY', 'MASSIVE_API_KEY', 'ALPHAVANTAGE_API_KEY', 'EULERPOOL_API_KEY'];
const env = Object.fromEntries(KEYS.filter((k) => process.env[k]).map((k) => [k, process.env[k]]));
const state = {}, t0 = Date.now();
await feeds.runJobs(env, state, 20);
console.log(`data jobs: ${((Date.now() - t0) / 1000).toFixed(1)} s, state ${JSON.stringify(state).length} bytes`);
const j = feeds.dataReport(state);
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
const leak = KEYS.filter((k) => env[k] && JSON.stringify(j).includes(env[k]));
console.log(leak.length ? 'KEY LEAK in /data: ' + leak.join(', ') : 'no key appears in /data');
const q = await feeds.quotes(['ES=F', 'NQ=F', 'YM=F', 'RTY=F', 'CL=F', '^VIX']);
console.log('live quotes:', JSON.stringify(Object.fromEntries(Object.entries(q.quotes).map(([k, v]) => [k, `${v.last} ${v.src}`]))), 'errors:', JSON.stringify(q.errors));
if (leak.length) process.exit(1);
