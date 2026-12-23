// Offline test of the Worker's iTick -> Yahoo fallback (worker/live-proxy.js). Fakes both sources, so it uses no key
// and no quota. Run: node tools/worker_itick_test.mjs
import assert from 'node:assert/strict';
import worker from '../worker/live-proxy.js';

const MIN = 60000, SYMS = ['ES=F', 'NQ=F', 'YM=F', 'RTY=F', 'CL=F'];
let itickReply, yahooReply, asked = [];
globalThis.fetch = async (url) => {
  const u = new URL(String(url));
  if (u.hostname === 'api-free.itick.org') { asked.push(u.searchParams.get('code')); return itickReply(); }
  if (u.hostname === 'query1.finance.yahoo.com' && u.searchParams.get('interval') === '1m') return yahooReply();
  return new Response('offline', { status: 503 });           // the data jobs are not under test
};
const json = (o) => new Response(JSON.stringify(o));
const itickPrice = (ageMin) => () => json({ code: 0, data: { ld: 100, t: Date.now() - ageMin * MIN, o: 99, h: 101, l: 98, p: 99 } });
const yahooPrice = (ageMin) => () => json({ chart: { result: [{ meta: { regularMarketPrice: 200, regularMarketTime: Math.floor((Date.now() - ageMin * MIN) / 1000) } }] } });

function setup(itick, extra = {}) {
  const store = new Map(itick ? [['state', JSON.stringify({ itick, data: {}, status: {}, due: {}, hist: {} })]] : []);
  return { ITICK_API_KEY: 'test', ITICK_GAP_MS: '1', ...extra,
    ITICK_KV: { get: async (k) => (store.has(k) ? JSON.parse(store.get(k)) : null), put: async (k, v) => { store.set(k, v); } } };
}
async function cron(env) { const w = []; await worker.scheduled({}, env, { waitUntil: (p) => w.push(p) }); await Promise.all(w); }
let skew = 0;
const realNow = Date.now; Date.now = () => realNow() + skew;
async function live(env) {
  skew += 11000;                                             // step past the Worker's 10 s read cache
  return (await worker.fetch(new Request('https://worker.example/live?symbols=' + SYMS.join(',')), env, {})).json();
}
// What the old code left in KV: "fetched" just now, although the price itself is 43 hours old.
const frozen = () => ({ at: Date.now(), errors: [], fetched: Object.fromEntries(SYMS.map((s) => [s, Date.now()])),
  quotes: Object.fromEntries(SYMS.map((s) => [s, { last: 100, time: new Date(Date.now() - 43 * 60 * MIN).toISOString(), src: 'iTick' }])) });
const allFrom = (j, src) => SYMS.forEach((s) => assert.equal(j.quotes[s] && j.quotes[s].src, src, s));

const tests = {
  'a live iTick price is used': async () => {
    itickReply = itickPrice(1); yahooReply = yahooPrice(0);
    const env = setup(); await cron(env); allFrom(await live(env), 'iTick');
  },
  'a frozen quote saved by the old code gives way to Yahoo at once': async () => {
    yahooReply = yahooPrice(0); allFrom(await live(setup(frozen())), 'Yahoo');
  },
  'empty replies do not refresh the old quote, and are reported': async () => {
    for (const empty of [{}, { code: 0 }, { code: 0, data: null }, { code: 0, data: {} }]) {
      itickReply = itickPrice(0); yahooReply = yahooPrice(0);
      const env = setup(); await cron(env);
      itickReply = () => json(empty); skew += 16 * MIN; await cron(env);
      const j = await live(env); allFrom(j, 'Yahoo');
      assert.match(j.errors.itick, /ES: no price in reply/);
      yahooReply = () => new Response('', { status: 500 });
      assert.deepEqual((await live(env)).quotes, {});       // no frozen price passed off as current
    }
  },
  'market closed: the last iTick price stays if Yahoo fails or is older': async () => {
    itickReply = itickPrice(120); yahooReply = () => new Response('', { status: 500 });
    const env = setup(); await cron(env); const j = await live(env); allFrom(j, 'iTick');
    assert.match(j.errors['ES=F'], /HTTP 500/);
    yahooReply = yahooPrice(300); allFrom(await live(env), 'iTick');
    yahooReply = yahooPrice(0); allFrom(await live(env), 'Yahoo');
  },
  'symbols that get empty replies do not block the rotation': async () => {
    itickReply = () => json({}); asked = [];
    const env = setup(null, { ITICK_CALLS: '1' });
    for (let i = 0; i < 5; i++) { await cron(env); skew += MIN; }
    assert.deepEqual([...asked].sort(), ['CL', 'ES', 'NQ', 'RTY', 'YM']);
  },
};
let failed = 0;
for (const [name, fn] of Object.entries(tests)) {
  try { await fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + e.message); }
}
process.exit(failed ? 1 : 0);
