#!/usr/bin/env node
// Zero-dependency local server: serves the app and forwards Alpaca API calls (avoids browser CORS limits).
// Usage: node server/server.js [--port 8080] [--lan]
// Optional: set ALPACA_KEY_ID / ALPACA_SECRET_KEY (and ALPACA_ENV=live|paper) so browsers need no keys.
const http = require('http'), https = require('https'), fs = require('fs'), path = require('path'), os = require('os');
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

http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  const p = u.pathname;
  if (req.method !== 'GET') { res.writeHead(405); return res.end(); }
  if (p.endsWith('/proxy/health')) { res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); return res.end(JSON.stringify({ ok: true, serverKeys: !!(KEY && SECRET) })); }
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
