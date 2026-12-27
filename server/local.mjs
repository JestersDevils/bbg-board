#!/usr/bin/env node
// Local LAN server: the dashboard plus everything the Cloudflare Worker does, running on this PC so it updates faster.
//   GET  /proxy/health   what this server offers (the app switches to it automatically)
//   GET  /proxy/live     live quotes: iTick + Yahoo, the Worker's own code (worker/live-proxy.js), 4 s cache
//   GET  /proxy/data     news, calendar, FedWatch, Treasury curve, Massive, Alpha Vantage, Eulerpool: the Worker's jobs,
//                        run here every minute with shorter intervals (EVERY_* below), state kept in .cache/
//   WS   /proxy/stream   ONE shared upstream stock stream for every device on the LAN: Alpaca (if its keys are set)
//                        for US stocks, Finnhub for FX and as the fallback; sent to the app in Finnhub's message format
//   POST /proxy/pull     rebuild data/market.json now with tools/fetch_data.py (also on its own every 15 min;
//                        PULL_MARKET_MIN / PULL_OFF_MIN change it; the build caches its keyed sources)
//   POST /proxy/keys     save or remove keys typed in the app's KEYS & LOGINS tab; only from this PC (http://localhost)
// Keys come from environment variables, which server/start-local.ps1 fills from the encrypted file written by
// server/set-keys.ps1 or server/save-keys.ps1. They are never sent back to a browser, written unencrypted or logged. Zero dependencies; Node 22+.
// Usage: node server/local.mjs [--port 8080] [--localhost]
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import worker from '../worker/live-proxy.js';

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 && args[i + 1] ? args[i + 1] : d; };
const PORT = +opt('--port', process.env.PORT || 8080) || 8080;
const HOST = args.includes('--localhost') ? '127.0.0.1' : '0.0.0.0';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CACHE = path.join(ROOT, '.cache');
const STATE_FILE = path.join(CACHE, 'local-worker-state.json');
const SNAP = path.join(ROOT, 'data', 'market.json');
fs.mkdirSync(CACHE, { recursive: true });
fs.mkdirSync(path.dirname(SNAP), { recursive: true });

const SECRET_NAMES = ['ITICK_API_KEY', 'FINNHUB_API_KEY', 'MASSIVE_API_KEY', 'ALPHAVANTAGE_API_KEY', 'EULERPOOL_API_KEY', 'ALPACA_API_KEY_ID', 'ALPACA_API_SECRET_KEY', 'BLS_CONTACT_EMAIL'];
const secret = (k) => (process.env[k] || '').trim();
const secretValues = new Set();   // every value used since the start, replaced ones included, so none reaches the log
const rememberSecrets = () => SECRET_NAMES.map(secret).filter((v) => v.length >= 6).forEach((v) => secretValues.add(v));
rememberSecrets();
const mask = (s) => [...secretValues].reduce((t, v) => t.split(v).join('***'), String(s == null ? '' : s));
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), mask(a.join(' ')));

// ---------- The Worker, run locally ----------
let store = {};
try { store = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')); } catch (e) { /* first start */ }
const kv = {
  async get(k, type) { const v = store[k]; return v == null ? null : type === 'json' ? JSON.parse(v) : v; },
  async put(k, v) { store[k] = v; const tmp = STATE_FILE + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(store)); fs.renameSync(tmp, STATE_FILE); },
};
// Free-tier limits: iTick 5 calls a minute per key, shared with the Cloudflare Worker (5 every 2 min), so 1 a minute here
// (2 hit 429 now and then).
// Massive (5 a minute), Alpha Vantage (25 a day) and Eulerpool keep the Worker's intervals; the keyless and generous jobs run faster.
const env = { ITICK_KV: kv, DATA_TASKS_PER_RUN: '3', ITICK_CALLS: '1', EVERY_FH: '2', EVERY_RSS0: '5', EVERY_RSS1: '5',   // Google News (AP, Reuters) answers 429 when asked more often
   EVERY_FF: '15', EVERY_FEDWATCH: '10', EVERY_TREASURY: '30' };   // Forex Factory throttles frequent reads: 15 min
for (const k of ['DATA_TASKS_PER_RUN', 'ITICK_CALLS', 'ITICK_SYMBOLS', 'EVERY_FH', 'EVERY_RSS0', 'EVERY_RSS1', 'EVERY_FF', 'EVERY_FEDWATCH', 'EVERY_TREASURY']) if (process.env[k]) env[k] = process.env[k];
const loadWorkerKeys = () => ['ITICK_API_KEY', 'FINNHUB_API_KEY', 'MASSIVE_API_KEY', 'ALPHAVANTAGE_API_KEY', 'EULERPOOL_API_KEY'].forEach((k) => { if (secret(k)) env[k] = secret(k); else delete env[k]; });
loadWorkerKeys();

let running = false, firstRun = true;
async function scheduled() {
  if (running) return;
  running = true;
  const waits = [];
  try {
    const e = firstRun ? { ...env, DATA_TASKS_PER_RUN: '20' } : env;   // first run after a start: every overdue job at once
    await worker.scheduled({}, e, { waitUntil: (p) => waits.push(p) });
    await Promise.all(waits);
    firstRun = false;
  } catch (err) { log('scheduled run failed:', err && err.message); }
  running = false;
}

const workerCall = async (pathAndQuery) => {
  const res = await worker.fetch(new Request('http://localhost:' + PORT + pathAndQuery, { headers: { Origin: 'http://localhost:8080' } }), env, { waitUntil() {} });
  return res.json();
};

async function data(res) {
  const j = await workerCall('/data');
  j.source = 'Local server';
  (j.feeds || []).forEach((f) => { f.group = 'Local server'; f.detail = String(f.detail || '').replace(/Worker secret (\w+) not set/, '$1 not saved: add it in SETTINGS → KEYS & LOGINS on the PC, or run set-keys.bat'); });
  send(res, 200, j);
}

const quoteCache = new Map();   // symbol -> { at, q }: many devices polling share one upstream call
async function live(u, res) {
  const syms = [...new Set((u.searchParams.get('symbols') || '').split(',').map((s) => s.trim()).filter((s) => /^[\w^=.\-]{1,20}$/.test(s)))].slice(0, 120);
  const quotes = {}, now = Date.now(), need = [];
  syms.forEach((s) => { const c = quoteCache.get(s); if (c && now - c.at < 4000) quotes[s] = c.q; else need.push(s); });
  let out = { errors: {}, source: 'cache' };
  for (let i = 0; i < need.length; i += 40) {
    const j = await workerCall('/live?symbols=' + encodeURIComponent(need.slice(i, i + 40).join(',')));
    Object.entries(j.quotes || {}).forEach(([s, q]) => { quotes[s] = q; quoteCache.set(s, { at: Date.now(), q }); });
    out = { ...j, errors: { ...out.errors, ...(j.errors || {}) } };
  }
  send(res, 200, { ...out, quotes });
}

// CoinGecko's free API allows a few calls a minute per IP: every device on the LAN shares one cached copy (2 min),
// and the last good copy is served when it says 429.
const cgCache = new Map();
async function coingecko(sub, search, res) {
  if (!/^(coins\/markets|global)$/.test(sub)) return send(res, 404, { message: 'unknown' });
  const k = sub + search, hit = cgCache.get(k);
  if (hit && Date.now() - hit.at < 120000) return send(res, 200, hit.j);
  try {
    const r = await fetch('https://api.coingecko.com/api/v3/' + sub + search, { headers: { Accept: 'application/json', 'User-Agent': 'Mozilla/5.0 (markets-monitor)' }, signal: AbortSignal.timeout(15000) });
    if (!r.ok) throw new Error('CoinGecko ' + r.status);
    const j = await r.json(); cgCache.set(k, { at: Date.now(), j }); send(res, 200, j);
  } catch (e) { if (hit) send(res, 200, hit.j); else send(res, 502, { error: e.message }); }
}

// ---------- Snapshot rebuild (tools/fetch_data.py with the keys) ----------
const pullState = { running: false, at: null, ok: null, message: '' };
const etParts = () => Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short', hour: 'numeric', hour12: false }).formatToParts(new Date()).map((p) => [p.type, p.value]));
const pullEveryMin = () => { const p = etParts(), h = +p.hour % 24, wk = !['Sat', 'Sun'].includes(p.weekday);
  return wk && h >= 4 && h < 20 ? +(process.env.PULL_MARKET_MIN || 15) : +(process.env.PULL_OFF_MIN || 15); };
const snapAgeMin = () => { try { return (Date.now() - fs.statSync(SNAP).mtimeMs) / 60000; } catch (e) { return Infinity; } };

function pull() {
  if (pullState.running) return Promise.resolve(pullState);
  pullState.running = true;
  const tmp = path.join(path.dirname(SNAP), 'market.tmp.json');
  const childEnv = { ...process.env, MM_CACHE_DIR: CACHE };   // the Python build reads the same key names the GitHub build uses
  const py = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
  log('snapshot build started');
  return new Promise((resolve) => execFile(py, [path.join(ROOT, 'tools', 'fetch_data.py'), tmp], { cwd: ROOT, timeout: 600000, env: childEnv, windowsHide: true, maxBuffer: 1 << 24 }, (err, out, errOut) => {
    const lines = String(out + errOut).trim().split(/\r?\n/);
    let ok = !err;
    try { if (ok) { JSON.parse(fs.readFileSync(tmp, 'utf8')); fs.renameSync(tmp, SNAP); } } catch (e) { ok = false; }
    Object.assign(pullState, { running: false, at: new Date().toISOString(), ok, message: mask(ok ? lines.find((l) => l.startsWith('wrote')) || 'done' : lines[lines.length - 1] || (err && err.message) || 'failed').slice(0, 300) });
    log('snapshot build', ok ? 'done' : 'FAILED:', pullState.message);
    resolve(pullState);
  }));
}
async function pullRoute(req, res) {
  if (!sameOrigin(req)) return send(res, 403, { ok: false, message: 'cross-site request refused' });
  if (!pullState.running && pullState.at && Date.now() - Date.parse(pullState.at) < 120000) return send(res, 200, { ok: pullState.ok, message: 'built ' + Math.round((Date.now() - Date.parse(pullState.at)) / 1000) + ' s ago: ' + pullState.message });
  const st = await pull();
  send(res, st.ok ? 200 : 500, { ok: st.ok, message: st.message });
}

// ---------- Shared stock stream ----------
// Browsers send Finnhub subscribe messages; this keeps one upstream connection per provider for every device
// (Finnhub's free plan allows one connection per key) and sends trades back in Finnhub's format, at most 4 times a second.
const STOCK = /^[A-Z][A-Z.]{0,5}$/;
const hub = { clients: new Set(), wanted: new Set(), alpaca: null, finnhub: null, alpacaDown: !(secret('ALPACA_API_KEY_ID') && secret('ALPACA_API_SECRET_KEY')), idleTimer: null, pending: {}, status: {} };
const viaAlpaca = (s) => !hub.alpacaDown && STOCK.test(s);

function broadcast(obj) { const t = JSON.stringify(obj); hub.clients.forEach((c) => c.send(t)); }
function queueTrade(s, p, t, v) { const o = hub.pending[s]; if (!o || t >= o.t) hub.pending[s] = { s, p, t, v }; }
setInterval(() => { const d = Object.values(hub.pending); if (!d.length) return; hub.pending = {}; broadcast({ type: 'trade', data: d }); }, 250);

function upstream(name, url, { onOpen, onMessage, fatal }) {
  const u = { sock: null, ready: false, closed: false, retry: 0, subs: new Set() };
  const connect = () => {
    if (u.closed) return;
    try { u.sock = new WebSocket(url); } catch (e) { hub.status[name] = 'error: ' + e.message; return; }
    u.sock.onopen = () => { u.retry = 0; hub.status[name] = 'connected'; onOpen(u); };
    u.sock.onmessage = (ev) => { if (u.closed) return; try { onMessage(u, JSON.parse(ev.data)); } catch (e) { /* ignore malformed frame */ } };
    u.sock.onerror = () => {};
    u.sock.onclose = (ev) => {
      u.ready = false;
      if (u.closed) return;
      if (fatal && fatal(u)) return;
      hub.status[name] = 'reconnecting (code ' + ev.code + ')';
      setTimeout(connect, Math.min(120000, 2000 * 2 ** u.retry++));
    };
  };
  u.close = () => { u.closed = true; try { u.sock && u.sock.close(); } catch (e) { /* already closed */ } };
  u.send = (o) => { try { u.sock.send(JSON.stringify(o)); } catch (e) { /* reconnecting: resubscribed on open */ } };
  connect();
  return u;
}

const ALPACA_FEED = (process.env.ALPACA_FEED || 'sip').toLowerCase();
let alpacaFeed = ALPACA_FEED;
function startAlpaca() {
  hub.alpaca = upstream('alpaca', 'wss://stream.data.alpaca.markets/v2/' + alpacaFeed, {
    onOpen: (u) => { u.subs = new Set(); u.send({ action: 'auth', key: secret('ALPACA_API_KEY_ID'), secret: secret('ALPACA_API_SECRET_KEY') }); },
    onMessage: (u, msgs) => (Array.isArray(msgs) ? msgs : [msgs]).forEach((m) => {
      if (m.T === 'success' && m.msg === 'authenticated') { u.ready = true; hub.status.alpaca = 'live (' + alpacaFeed + ')'; syncSubs(); }
      else if (m.T === 'error') {
        hub.status.alpaca = 'error ' + m.code + ': ' + m.msg;
        log('Alpaca stream:', m.code, m.msg);
        if (m.code === 409 && alpacaFeed === 'sip') { alpacaFeed = 'iex'; u.close(); startAlpaca(); }      // plan without SIP: use IEX
        else if ([401, 402, 404, 406, 409].includes(m.code)) { u.close(); alpacaOff('Alpaca ' + m.code + ' ' + m.msg); }   // 406 = another app holds the connection: leave it alone
      } else if (m.T === 't' && m.S && m.p) queueTrade(m.S, +m.p, Date.parse(m.t) || Date.now(), +m.s || 0);
    }),
  });
}
function alpacaOff(why) {
  hub.alpacaDown = true; hub.alpaca = null; hub.status.alpaca = 'off: ' + why + ' (stocks use Finnhub)';
  setTimeout(() => { if (hub.alpacaDown && secret('ALPACA_API_KEY_ID') && secret('ALPACA_API_SECRET_KEY')) { hub.alpacaDown = false; if (hub.clients.size) { startAlpaca(); syncSubs(); } } }, 30 * 60000);   // try again in 30 min
  syncSubs();
}
function startFinnhub() {
  hub.finnhub = upstream('finnhub', 'wss://ws.finnhub.io?token=' + encodeURIComponent(secret('FINNHUB_API_KEY')), {
    onOpen: (u) => { u.ready = true; u.subs = new Set(); syncSubs(); },
    onMessage: (u, m) => {
      if (m.type === 'trade') (m.data || []).forEach((t) => queueTrade(t.s, +t.p, +t.t, +t.v || 0));
      else if (m.type === 'error') { hub.status.finnhub = 'error: ' + m.msg; broadcast({ type: 'error', msg: m.msg }); }
    },
  });
}
function syncSubs() {   // subscribe each wanted symbol on the right upstream, and only there
  for (const [u, mine, sub, unsub] of [
    [hub.alpaca, (s) => viaAlpaca(s), (u, s) => u.send({ action: 'subscribe', trades: s }), (u, s) => u.send({ action: 'unsubscribe', trades: s })],
    [hub.finnhub, (s) => !viaAlpaca(s), (u, s) => s.forEach((x) => u.send({ type: 'subscribe', symbol: x })), (u, s) => s.forEach((x) => u.send({ type: 'unsubscribe', symbol: x }))],
  ]) {
    if (!u || !u.ready) continue;
    const want = [...hub.wanted].filter(mine), add = want.filter((s) => !u.subs.has(s)), drop = [...u.subs].filter((s) => !want.includes(s));
    if (add.length) sub(u, add); if (drop.length) unsub(u, drop);
    u.subs = new Set(want);
  }
}
function startStreams() {
  if (!hub.alpacaDown && !hub.alpaca) startAlpaca();
  if (secret('FINNHUB_API_KEY') && !hub.finnhub) startFinnhub();
}
function restartStreams() {   // after a stream key changed
  hub.alpaca && hub.alpaca.close(); hub.finnhub && hub.finnhub.close();
  hub.alpaca = hub.finnhub = null; hub.status = {}; alpacaFeed = ALPACA_FEED;
  hub.alpacaDown = !(secret('ALPACA_API_KEY_ID') && secret('ALPACA_API_SECRET_KEY'));
  if (hub.clients.size) startStreams();
}
function streamOpened(c) {
  hub.clients.add(c); clearTimeout(hub.idleTimer);
  startStreams();
  if (!hub.alpaca && !hub.finnhub) c.send(JSON.stringify({ type: 'error', msg: 'no Alpaca or Finnhub key on the local server: run server\\set-keys.ps1' }));
}
function streamClosed(c) {
  hub.clients.delete(c);
  hub.wanted = new Set([...hub.clients].flatMap((x) => [...x.subs]));
  syncSubs();
  if (!hub.clients.size) hub.idleTimer = setTimeout(() => {   // nobody watching: free the connections (the hosted site shares the Finnhub key)
    if (hub.clients.size) return;
    hub.alpaca && hub.alpaca.close(); hub.finnhub && hub.finnhub.close(); hub.alpaca = hub.finnhub = null; hub.status = {};
  }, 60000);
}

// Minimal RFC 6455 server side: text frames, ping/pong, close. Client frames are masked.
function acceptWebSocket(req, socket) {
  const key = req.headers['sec-websocket-key'];
  if (!key || (req.headers.upgrade || '').toLowerCase() !== 'websocket') return socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
  const accept = crypto.createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n');
  socket.setNoDelay(true);
  const frame = (op, p) => { const n = p.length, h = n < 126 ? Buffer.from([0x80 | op, n]) : n < 65536 ? Buffer.from([0x80 | op, 126, n >> 8, n & 255]) : Buffer.concat([Buffer.from([0x80 | op, 127]), (() => { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(n)); return b; })()]); return Buffer.concat([h, p]); };
  let buf = Buffer.alloc(0), parts = [], open = true;
  const c = { subs: new Set(),
    send: (t) => { if (open && socket.writable) socket.write(frame(1, Buffer.from(t))); },
    close: () => { if (!open) return; open = false; try { socket.end(frame(8, Buffer.alloc(0))); } catch (e) { /* gone */ } streamClosed(c); } };
  const onText = (t) => {
    let m; try { m = JSON.parse(t); } catch (e) { return; }
    if (!/^(un)?subscribe$/.test(m.type) || !/^[\w:.=^\-]{1,30}$/.test(m.symbol || '')) return;
    if (m.type === 'subscribe') { if (c.subs.size < 80) c.subs.add(m.symbol); } else c.subs.delete(m.symbol);
    hub.wanted = new Set([...hub.clients].flatMap((x) => [...x.subs]));
    syncSubs();
  };
  socket.on('data', (d) => {
    buf = Buffer.concat([buf, d]);
    while (buf.length >= 2) {
      const op = buf[0] & 15, fin = buf[0] & 128, masked = buf[1] & 128;
      let len = buf[1] & 127, off = 2;
      if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; }
      else if (len === 127) { if (buf.length < 10) return; len = Number(buf.readBigUInt64BE(2)); off = 10; }
      if (len > 1 << 20 || !masked) { socket.destroy(); return; }
      if (buf.length < off + 4 + len) return;
      const m = buf.subarray(off, off + 4), p = Buffer.from(buf.subarray(off + 4, off + 4 + len));
      for (let i = 0; i < p.length; i++) p[i] ^= m[i & 3];
      buf = buf.subarray(off + 4 + len);
      if (op === 8) { c.close(); return; }
      if (op === 9) { socket.write(frame(10, p)); continue; }
      if (op === 10) continue;
      if (op === 1 || op === 0 || op === 2) { parts.push(p); if (fin) { const whole = Buffer.concat(parts); parts = []; if (op !== 2) onText(whole.toString('utf8')); } }
    }
  });
  socket.on('close', () => { if (open) { open = false; streamClosed(c); } });
  socket.on('error', () => socket.destroy());
  streamOpened(c);
}

// ---------- Saving keys from the app ----------
// Only a page opened on this PC as http://localhost may change keys: other devices would send them unencrypted over the
// network. The Host check stops DNS rebinding, and Origin + JSON stop other sites' pages from posting here.
function keysEditable(req) {
  const ip = String(req.socket.remoteAddress || '').replace(/^::ffff:/, '');
  return (ip === '::1' || /^127\./.test(ip)) && /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(req.headers.host || '');
}
function readBody(req, max) {
  return new Promise((resolve, reject) => {
    let n = 0; const parts = [];
    req.on('data', (d) => { n += d.length; if (n > max) { reject(new Error('request too large')); req.destroy(); } else parts.push(d); });
    req.on('end', () => resolve(Buffer.concat(parts).toString('utf8')));
    req.on('error', reject);
  });
}
function saveKeys(change) {   // resolves when the encrypted file is written; the keys go through standard input
  return new Promise((resolve, reject) => {
    const ps = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(ROOT, 'server', 'save-keys.ps1')], { windowsHide: true, timeout: 30000 });
    let err = '';
    ps.stderr.on('data', (d) => { err += d; });
    ps.stdin.on('error', () => {});   // reported by 'error' or 'close'
    ps.on('error', (e) => reject(new Error(e.code === 'ENOENT' ? 'PowerShell was not found: saving keys here needs Windows' : e.message)));
    ps.on('close', (code) => { if (code === 0) return resolve(); log('saving keys failed:', err.trim().slice(0, 300)); reject(new Error('the encrypted key file could not be written (see the server window)')); });
    ps.stdin.end(JSON.stringify(change));
  });
}
let savingKeys = false;
async function keysRoute(req, res) {
  if (!keysEditable(req)) return send(res, 403, { ok: false, message: `keys can only be changed on the PC that runs the server, at http://localhost:${PORT}/` });
  if (!req.headers.origin || !sameOrigin(req) || !/^application\/json\b/.test(req.headers['content-type'] || '')) return send(res, 403, { ok: false, message: 'cross-site request refused' });
  if (savingKeys) return send(res, 409, { ok: false, message: 'keys are already being saved' });
  savingKeys = true;
  try {
    let j; try { j = JSON.parse(await readBody(req, 16384)); } catch (e) { return send(res, 400, { ok: false, message: 'bad request' }); }
    const set = {}, remove = SECRET_NAMES.filter((k) => Array.isArray(j && j.remove) && j.remove.includes(k));
    for (const k of SECRET_NAMES) {
      const v = j && j.set && j.set[k]; if (v == null || v === '') continue;
      if (typeof v !== 'string' || !/^[\x21-\x7e]{1,300}$/.test(v.trim())) return send(res, 400, { ok: false, message: k + ' has spaces or characters a key cannot contain' });
      set[k] = v.trim();
    }
    const changed = [...new Set([...Object.keys(set), ...remove])];
    if (!changed.length) return send(res, 400, { ok: false, message: 'nothing to save' });
    Object.values(set).filter((v) => v.length >= 6).forEach((v) => secretValues.add(v));
    try { await saveKeys({ set, remove: remove.filter((k) => !(k in set)) }); } catch (e) { return send(res, 500, { ok: false, message: mask(e.message) }); }
    changed.forEach((k) => { if (k in set) process.env[k] = set[k]; else delete process.env[k]; });
    loadWorkerKeys();
    if (changed.some((k) => /^(FINNHUB|ALPACA)_/.test(k))) restartStreams();
    log('keys updated from the dashboard:', changed.join(', '));
    send(res, 200, { ok: true, keys: keysSaved() });
  } finally { savingKeys = false; }
}
const keysSaved = () => Object.fromEntries(SECRET_NAMES.map((k) => [k, !!secret(k)]));

// ---------- HTTP ----------
// LAN only: loopback, private (RFC 1918), link-local and IPv6 unique-local addresses. Everything else is refused,
// on top of the Windows Firewall rule (Private profile, local subnet).
function lanAddress(ip) {
  ip = String(ip || '').replace(/^::ffff:/, '');
  if (ip === '::1' || /^127\./.test(ip) || /^10\./.test(ip) || /^192\.168\./.test(ip) || /^169\.254\./.test(ip)) return true;
  const m = ip.match(/^172\.(\d+)\./); if (m && +m[1] >= 16 && +m[1] <= 31) return true;
  return /^f[cd][0-9a-f]{2}:|^fe[89ab][0-9a-f]:/i.test(ip);
}
function sameOrigin(req) { const o = req.headers.origin; if (!o) return true; try { return new URL(o).host === req.headers.host; } catch (e) { return false; } }
function send(res, code, obj) { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(obj)); }

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json',
  '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.md': 'text/plain; charset=utf-8' };
const PUBLIC = /^\/(index\.html|manifest\.webmanifest|sw\.js|(css|js|icons|dist|data)\/[\w./-]+)$/;   // only the site's own files

const server = http.createServer(async (req, res) => {
  if (!lanAddress(req.socket.remoteAddress)) { res.writeHead(403); return res.end('LAN only'); }
  const u = new URL(req.url, 'http://x'), p = u.pathname;
  try {
    if (req.method === 'POST' && p === '/proxy/pull') return await pullRoute(req, res);
    if (req.method === 'POST' && p === '/proxy/keys') return await keysRoute(req, res);
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); return res.end(); }
    if (p === '/proxy/health') return send(res, 200, { ok: true, local: true, pull: true, live: true, data: true, stream: !!(secret('FINNHUB_API_KEY') || !hub.alpacaDown),
      keys: keysSaved(), keys_editable: keysEditable(req), stream_status: hub.status, stream_clients: hub.clients.size,
      snapshot: { age_min: Number.isFinite(snapAgeMin()) ? Math.round(snapAgeMin()) : null, next_in_min: pullEveryMin(), last: pullState } });
    if (p === '/proxy/live') return await live(u, res);
    if (p.startsWith('/proxy/coingecko/')) return await coingecko(p.slice(17), u.search, res);
    if (p === '/proxy/data') return await data(res);
    if (p.startsWith('/proxy/')) return send(res, 404, { message: 'unknown' });
    const rel = p === '/' ? '/index.html' : decodeURIComponent(p);
    if (!PUBLIC.test(rel) || rel.includes('..')) { res.writeHead(404); return res.end('Not found'); }
    const file = path.join(ROOT, rel);
    fs.readFile(file, (err, buf) => {
      if (err) { res.writeHead(404); return res.end('Not found'); }
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream', 'Cache-Control': rel.startsWith('/data/') ? 'no-store' : 'no-cache' });
      res.end(req.method === 'HEAD' ? undefined : buf);
    });
  } catch (e) { log('request', p, 'failed:', e && e.message); if (!res.headersSent) send(res, 502, { error: mask(e && e.message) }); }
});
server.on('upgrade', (req, socket) => {
  const p = new URL(req.url, 'http://x').pathname;
  if (!lanAddress(req.socket.remoteAddress) || p !== '/proxy/stream' || !sameOrigin(req)) return socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
  acceptWebSocket(req, socket);
});

server.listen(PORT, HOST, () => {
  log(`Markets dashboard (local server) on http://localhost:${PORT}/`);
  if (HOST === '0.0.0.0') Object.values(os.networkInterfaces()).flat().filter((i) => i && i.family === 'IPv4' && !i.internal)
    .forEach((i) => log(`  on your LAN: http://${i.address}:${PORT}/`));
  log('keys loaded:', SECRET_NAMES.filter(secret).map((k) => k.replace(/_API.*|_CONTACT.*/, '')).join(', ') || 'none (run server\\set-keys.ps1)');
  scheduled(); setInterval(scheduled, 60000);
  const failedRecently = () => pullState.ok === false && Date.now() - Date.parse(pullState.at) < 10 * 60000;   // a failed build waits 10 min
  const tick = () => { if (snapAgeMin() >= pullEveryMin() && !failedRecently()) pull(); };
  tick(); setInterval(tick, 60000);
});
server.on('error', (e) => { log('server error:', e.message); process.exit(1); });
