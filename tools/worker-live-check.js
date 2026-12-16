// Checks the deployed Cloudflare Worker end to end from the live Pages site (run by the "Diagnose live site" workflow):
// /live quotes, /data sections and feeds, the Finnhub relay at /stream, and what the dashboard's live feeds report.
const { chromium } = require('playwright');
const SITE = 'https://jestersdevils.github.io/bbg-board/';
(async () => {
  const b = await chromium.launch(), p = await b.newPage(), log = (...a) => console.log(...a);
  p.on('pageerror', (e) => log('[pageerror]', e.message));
  await p.goto(SITE, { waitUntil: 'load' });
  const W = await p.evaluate(() => MM_CONFIG.dataWorker);
  log('=== Worker', W);
  const live = await p.evaluate(async (w) => (await fetch(w + '/live?symbols=ES=F,NQ=F,CL=F,%5EVIX,AAPL')).json(), W);
  log('=== /live source:', live.source, '| errors:', JSON.stringify(live.errors));
  Object.entries(live.quotes || {}).forEach(([s, q]) => log('   ', s, q.last, q.src, q.time));
  const raw = await p.evaluate(async (w) => (await fetch(w + '/data')).text(), W);
  const data = JSON.parse(raw);
  log('=== /data generated', data.generated_at, '| sections:', Object.keys(data.sections || {}).join(', '));
  (data.feeds || []).forEach((f) => log('   ', f.ok === false ? 'BAD ' : 'ok  ', f.name, '-', (f.detail || '').slice(0, 120)));
  log('=== /data key-like strings (should be none):', (raw.match(/(token|apikey|api_key)=[A-Za-z0-9]{8,}/gi) || []).length);
  const stream = await p.evaluate((w) => new Promise((res) => {
    const out = { opened: false, msgs: [] }, ws = new WebSocket(w.replace(/^http/, 'ws') + '/stream');
    ws.onopen = () => { out.opened = true; ['AAPL', 'MSFT', 'SPY', 'BINANCE:BTCUSDT'].forEach((s) => ws.send(JSON.stringify({ type: 'subscribe', symbol: s }))); };
    ws.onmessage = (e) => { const m = JSON.parse(e.data); out.msgs.push(m.type + (m.data ? ' ' + m.data.length + ' ' + m.data[0].s + ' ' + m.data[0].p : m.msg ? ' ' + m.msg : '')); if (out.msgs.length >= 5) { ws.close(); res(out); } };
    ws.onclose = (e) => { out.close = e.code + ' ' + e.reason; res(out); };
    setTimeout(() => { try { ws.close(); } catch (e) {} res(out); }, 20000);
  }), W);
  log('=== /stream opened:', stream.opened, '| close:', stream.close || '-', '| messages:'); stream.msgs.forEach((m) => log('   ', m));
  await p.waitForTimeout(25000);
  log('=== dashboard live feeds:', JSON.stringify(await p.evaluate(() => Object.fromEntries(Object.entries(MM_LIVE.sources).map(([k, v]) => [k, v.state + ' ' + v.note])))));
  await b.close();
})();
