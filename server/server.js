#!/usr/bin/env node
// Zero-dependency local server: serves the app and forwards Alpaca API calls (avoids browser CORS limits).
// Usage: node server/server.js [--port 8080] [--lan]
// Optional: set ALPACA_KEY_ID / ALPACA_SECRET_KEY (and ALPACA_ENV=live|paper) so browsers need no keys.
const http = require('http'), https = require('https'), fs = require('fs'), path = require('path'), os = require('os'), { execFile } = require('child_process');
const args = process.argv.slice(2);
const PORT = +(args[args.indexOf('--port') + 1] || process.env.PORT || 8080) || 8080;
const HOST = args.includes('--lan') ? '0.0.0.0' : '127.0.0.1';
const ROOT = path.resolve(__dirname, '..');
const KEY = process.env.ALPACA_KEY_ID, SECRET = process.env.ALPACA_SECRET_KEY;
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json',
  '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.md': 'text/plain; charset=utf-8' };

function proxy(req, res, host, rest) {
  const h = { Accept: 'application/json', 'User-Agent': 'markets-monitor-local' };
  const id = req.headers['apca-api-key-id'] || KEY, sec = req.headers['apca-api-secret-key'] || SECRET;
  if (id && sec) { h['APCA-API-KEY-ID'] = id; h['APCA-API-SECRET-KEY'] = sec; }
  const up = https.request({ host, path: rest, method: 'GET', headers: h }, (r) => {
    res.writeHead(r.statusCode, { 'Content-Type': r.headers['content-type'] || 'application/json', 'Cache-Control': 'no-store' });
    r.pipe(res);
  });
  up.on('error', (e) => { res.writeHead(502, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ message: 'Upstream error: ' + e.message })); });
  up.end();
}

// POST /proxy/pull: rebuild data/market.json now with tools/fetch_data.py (needs Python + tools/requirements.txt).
let pulling = false;
function pull(req, res) {
  const send = (code, o) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(o)); };
  const ip = req.socket.remoteAddress || '';
  if (!/^(::1|127\.0\.0\.1|::ffff:127\.0\.0\.1)$/.test(ip) && !args.includes('--lan-pull')) return send(403, { ok: false, message: 'Data pulls are allowed from this computer only (start with --lan-pull to allow other devices).' });
  if (pulling) return send(409, { ok: false, message: 'A data pull is already running.' });
  pulling = true;
  fs.mkdirSync(path.join(ROOT, 'data'), { recursive: true });
  const py = process.platform === 'win32' ? 'python' : 'python3';
  execFile(py, [path.join(ROOT, 'tools', 'fetch_data.py'), path.join(ROOT, 'data', 'market.json')],
    { cwd: ROOT, timeout: 300000, env: Object.assign({}, process.env, { MM_CACHE_DIR: path.join(ROOT, '.cache') }) }, (err, out, errOut) => {
      pulling = false;
      const lines = String(out + errOut).trim().split(/\r?\n/);
      if (err) return send(500, { ok: false, message: lines[lines.length - 1] || err.message });
      send(200, { ok: true, message: lines.find((l) => l.startsWith('wrote')) || 'done' });
    });
}

// GET /proxy/live?symbols=A,B: latest quotes from Yahoo Finance's chart API (polled by the app).
const liveCache = new Map();
function yahooQuote(sym) {
  const hit = liveCache.get(sym);
  if (hit && Date.now() - hit.at < 5000) return Promise.resolve(hit.q);
  return new Promise((resolve, reject) => {
    const r = https.get({ host: 'query1.finance.yahoo.com', path: '/v8/finance/chart/' + encodeURIComponent(sym) + '?interval=1m&range=1d&includePrePost=true',
      headers: { 'User-Agent': 'Mozilla/5.0 (markets-monitor)', Accept: 'application/json' }, timeout: 10000 }, (res) => {
      let b = ''; res.on('data', (c) => { b += c; });
      res.on('end', () => {
        try {
          const x = JSON.parse(b).chart.result[0], m = x.meta || {}, ts = x.timestamp || [], cl = ((x.indicators || {}).quote || [{}])[0].close || [];
          let last = m.regularMarketPrice, t = m.regularMarketTime;
          for (let k = cl.length - 1; k >= 0; k--) if (cl[k] != null) { if (t == null || ts[k] > t) { last = cl[k]; t = ts[k]; } break; }
          const q = { last, time: t ? new Date(t * 1000).toISOString() : null, high: m.regularMarketDayHigh, low: m.regularMarketDayLow, prev_close: m.chartPreviousClose || m.previousClose };
          liveCache.set(sym, { at: Date.now(), q }); resolve(q);
        } catch (e) { reject(new Error(res.statusCode === 200 ? 'no data' : 'HTTP ' + res.statusCode)); }
      });
    });
    r.on('timeout', () => r.destroy(new Error('timeout'))); r.on('error', reject);
  });
}
async function live(u, res) {
  const syms = [...new Set((u.searchParams.get('symbols') || '').split(',').map((x) => x.trim()).filter((x) => /^[\w^=.\-]{1,20}$/.test(x)))].slice(0, 80);
  const quotes = {}, errors = {};
  for (let i = 0; i < syms.length; i += 8) {
    await Promise.all(syms.slice(i, i + 8).map((s) => yahooQuote(s).then((q) => { quotes[s] = q; }, (e) => { errors[s] = e.message; })));
  }
  res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify({ quotes, errors, source: 'Yahoo Finance chart API' }));
}

http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  const p = u.pathname;
  if (req.method === 'POST' && p.endsWith('/proxy/pull')) return pull(req, res);
  if (req.method !== 'GET') { res.writeHead(405); return res.end(); }
  if (p.endsWith('/proxy/health')) { res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); return res.end(JSON.stringify({ ok: true, serverKeys: !!(KEY && SECRET), pull: true, live: true })); }
  if (p.endsWith('/proxy/live')) return live(u, res);
  let m = p.match(/\/proxy\/data(\/v\d.*)$/);
  if (m) return proxy(req, res, 'data.alpaca.markets', m[1] + u.search);
  m = p.match(/\/proxy\/trade(\/v\d.*)$/);
  if (m) {
    const env = (req.headers['x-alpaca-env'] || process.env.ALPACA_ENV || 'paper') === 'live' ? 'api.alpaca.markets' : 'paper-api.alpaca.markets';
    if (!/^\/v2\/clock$/.test(m[1])) { res.writeHead(403); return res.end('{"message":"Only /v2/clock is forwarded"}'); }
    return proxy(req, res, env, m[1] + u.search);
  }
  const file = path.normalize(path.join(ROOT, decodeURIComponent(p === '/' ? '/index.html' : p)));
  if (!file.startsWith(ROOT) || file.includes(`${path.sep}server${path.sep}`)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, buf) => {
    if (err) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream' });
    res.end(buf);
  });
}).listen(PORT, HOST, () => {
  console.log(`US Markets Monitor running:  http://localhost:${PORT}/`);
  if (HOST === '0.0.0.0') Object.values(os.networkInterfaces()).flat().filter((i) => i && i.family === 'IPv4' && !i.internal)
    .forEach((i) => console.log(`  On other devices (same Wi-Fi):  http://${i.address}:${PORT}/`));
  if (KEY && SECRET) console.log('  Using API keys from environment variables.');
  console.log('Press Ctrl+C to stop.');
});
