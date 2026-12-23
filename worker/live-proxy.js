// Cloudflare Worker (free plan) for the hosted dashboard. Two jobs:
//
// 1. Live quotes (any path except /data, ?symbols=ES=F,^VIX,...): futures, indices, VIX, DXY, FX, commodities,
//    yields and stocks. iTick first for the symbols its scheduled run refreshes, Yahoo Finance for the rest.
// 2. Data refresh (GET /data): the scheduled run (cron "*/2 * * * *") keeps these sections fresh in KV, so the
//    dashboard no longer waits for a GitHub build to see them:
//      news            Finnhub market news + publisher RSS feeds                       every 10 min
//      ff              Forex Factory calendar for this week (actuals as released)      hourly
//      fedwatch        FOMC probabilities: fed funds futures (Yahoo) + NY Fed EFFR     hourly
//      treasury        U.S. Treasury official par yield curve                          every 2 h
//      massive         Massive /fed/v1: funding conditions, economy, indicators        every 6 h
//      av              Alpha Vantage: payrolls, retail sales, GDP                      daily
//      eulerpool       Eulerpool: sovereign spreads, credit spreads, default probs     every 12 h
//    The GitHub build still runs a few times a day for everything else and as a fallback.
//
// Secrets (Settings -> Variables and Secrets, type "Secret"; values are never sent to the browser or logged):
//   ITICK_API_KEY, FINNHUB_API_KEY, MASSIVE_API_KEY, ALPHAVANTAGE_API_KEY, EULERPOOL_API_KEY.
//   Each one is optional: without it that section is simply skipped.
// Bindings: KV namespace bound as ITICK_KV (the name is historical; it now holds all of the Worker's data),
//   cron trigger "*/2 * * * *". Setup: docs/cloudflare-worker-setup.md.
//
// Free-plan limits this respects: one KV write per scheduled run (720 a day, limit 1,000), at most 50 outbound
// requests per run, one data job per run (DATA_TASKS_PER_RUN), Massive 5 calls a minute, Alpha Vantage 25 a day.
//
// Optional plain-text variables: ITICK_HOST (default https://api-free.itick.org), ITICK_SYMBOLS, ITICK_CALLS (default 5),
// ITICK_GAP_MS (default 2500), DATA_TASKS_PER_RUN (default 1), SNAPSHOT_URL (the GitHub snapshot, used once to seed history).

const ALLOW_ORIGINS = ['https://jestersdevils.github.io', 'http://localhost:8080', 'null'];   // 'null' = the single-file dist/markets-monitor.html opened from disk; add your own if you host elsewhere
const SNAPSHOT_URL = 'https://jestersdevils.github.io/bbg-board/data/market.json';
const UA = 'Mozilla/5.0 (markets-monitor)';                // same identification the GitHub build uses
const SECRETS = ['ITICK_API_KEY', 'FINNHUB_API_KEY', 'MASSIVE_API_KEY', 'ALPHAVANTAGE_API_KEY', 'EULERPOOL_API_KEY'];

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
const fnum = (v) => { if (v === null || v === undefined || v === '' || v === '.') return null; const x = Number(v); return Number.isFinite(x) ? x : null; };
const r = (x, d = 2) => (x == null || !Number.isFinite(x) ? null : Math.round(x * 10 ** d) / 10 ** d);
const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
const iso = (ms) => (ms ? new Date(ms).toISOString() : null);
const etDate = (d = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
const addDays = (ymd, n) => new Date(Date.parse(ymd + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
const mask = (s, env) => SECRETS.reduce((t, k) => (env[k] ? t.split(env[k]).join('***') : t), String(s));

async function get(url, { text = false, headers = {}, timeout = 20000 } = {}) {
  const res = await fetch(url, { headers: { 'User-Agent': UA, Accept: text ? '*/*' : 'application/json', ...headers }, signal: AbortSignal.timeout(timeout) });
  if (!res.ok) {
    const b = (await res.text().catch(() => '')).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120);
    throw new Error(`HTTP ${res.status}${b ? ' ' + b : ''}`);
  }
  return text ? res.text() : res.json();
}

// ================================================================================================
// iTick (live quotes for a few symbols, refreshed by the scheduled run)
// ================================================================================================
const ITICK_FRESH_MS = 15 * 60000;                        // an older iTick quote gives way to Yahoo
const itickList = (env) => (env.ITICK_SYMBOLS ? env.ITICK_SYMBOLS.split(',').map((s) => s.trim()) : ITICK_DEFAULT).filter((s) => ITICK[s]);

async function itickRound(env, st) {
  st = st || { at: 0, quotes: {}, fetched: {}, errors: [] };
  const calls = Math.max(1, Number(env.ITICK_CALLS) || 5), gap = Number(env.ITICK_GAP_MS) || 2500;
  const host = (env.ITICK_HOST || 'https://api-free.itick.org').replace(/\/+$/, '');
  st.tried = st.tried || {};                               // last attempt (sets the order); st.fetched = last reply with a price
  const due = itickList(env).sort((a, b) => (st.tried[a] || 0) - (st.tried[b] || 0)).slice(0, calls);   // oldest first
  st.errors = []; st.at = Date.now();
  for (const [i, sym] of due.entries()) {
    if (i) await sleep(gap);
    const [type, region, code] = ITICK[sym];
    st.tried[sym] = Date.now();
    try {
      const res = await fetch(`${host}/${type}/quote?region=${region}&code=${code}`, { headers: { accept: 'application/json', token: env.ITICK_API_KEY } });
      const j = await res.json().catch(() => ({}));
      if (!res.ok || (j.code !== 0 && j.code !== undefined)) throw new Error(`HTTP ${res.status} ${(j.msg || j.message || '').toString().slice(0, 80)}`);
      const d = j.data || {};
      if (!num(d.ld) || !num(d.t)) {                       // answered, but no price: say so instead of skipping silently
        st.errors.push(`${code}: no price in reply (` + (Object.keys(d).length ? 'fields ' + Object.keys(d).slice(0, 12).join(',') : 'data ' + String(JSON.stringify(j.data)).slice(0, 60)) + ')');
        continue;
      }
      const t = num(d.t) > 1e11 ? num(d.t) : num(d.t) * 1000;
      st.quotes[sym] = { last: num(d.ld), time: new Date(t).toISOString(), open: num(d.o), high: num(d.h), low: num(d.l), prev_close: num(d.p), src: 'iTick' };
      st.fetched[sym] = Date.now();
    } catch (e) {
      st.errors.push(`${code}: ${mask(e.message, env)}`);
      if (/429/.test(e.message)) break;                    // rate limited: stop this round
    }
  }
  return st;
}

// Finnhub trade stream relayed through the Worker, so the FINNHUB_API_KEY secret never reaches a browser.
// The dashboard connects to wss://<worker>/stream and sends Finnhub's own subscribe messages; trades come back unchanged.
async function finnhubStream(req, env, origin) {
  if ((req.headers.get('Upgrade') || '').toLowerCase() !== 'websocket') return new Response('expected a WebSocket upgrade', { status: 426 });
  if (!ALLOW_ORIGINS.includes(origin)) return new Response('origin not allowed', { status: 403 });
  if (!env.FINNHUB_API_KEY) return new Response('FINNHUB_API_KEY secret not set on this Worker', { status: 503 });
  const r = await fetch('https://ws.finnhub.io/?token=' + encodeURIComponent(env.FINNHUB_API_KEY), { headers: { Upgrade: 'websocket' } });
  const up = r.webSocket;
  if (!up) return new Response('Finnhub refused the stream: HTTP ' + r.status + ' ' + (await r.text().catch(() => '')).slice(0, 200).replace(/token=\w+/g, 'token=***'), { status: 502 });
  const [client, server] = Object.values(new WebSocketPair());
  up.accept(); server.accept();
  server.addEventListener('message', (e) => {             // pass on only (un)subscribe requests for plain symbols
    try { const m = JSON.parse(e.data); if (/^(un)?subscribe$/.test(m.type) && /^[\w:.=^\-]{1,30}$/.test(m.symbol)) up.send(JSON.stringify({ type: m.type, symbol: m.symbol })); } catch (err) { /* ignore */ }
  });
  up.addEventListener('message', (e) => { try { server.send(e.data); } catch (err) { /* client gone */ } });
  const shut = (ws) => () => { try { ws.close(1000, 'closed'); } catch (err) { /* already closed */ } };
  server.addEventListener('close', shut(up)); server.addEventListener('error', shut(up));
  up.addEventListener('close', shut(server)); up.addEventListener('error', shut(server));
  return new Response(null, { status: 101, webSocket: client });
}

async function yahoo(sym) {
  const res = await fetch('https://query1.finance.yahoo.com/v8/finance/chart/' + encodeURIComponent(sym) + '?interval=1m&range=1d&includePrePost=true',
    { headers: { 'User-Agent': UA, Accept: 'application/json' }, cf: { cacheTtl: 5, cacheEverything: true } });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  const x = (await res.json()).chart.result[0], m = x.meta || {}, ts = x.timestamp || [], cl = ((x.indicators || {}).quote || [{}])[0].close || [];
  let last = m.regularMarketPrice, t = m.regularMarketTime;
  for (let k = cl.length - 1; k >= 0; k--) if (cl[k] != null) { if (t == null || ts[k] > t) { last = cl[k]; t = ts[k]; } break; }
  return { last, time: t ? new Date(t * 1000).toISOString() : null, high: m.regularMarketDayHigh, low: m.regularMarketDayLow, prev_close: m.chartPreviousClose || m.previousClose, src: 'Yahoo' };
}

// ================================================================================================
// News: Finnhub + publisher RSS
// ================================================================================================
const GN = 'https://news.google.com/rss/search?hl=en-US&gl=US&ceid=US:en&q=';
const RSS = [   // [source, url]: publisher RSS where offered; Google News search where the publisher has none (AP, Reuters)
  ['CNBC', 'https://www.cnbc.com/id/100003114/device/rss/rss.html'],
  ['CNBC', 'https://www.cnbc.com/id/20910258/device/rss/rss.html'],
  ['CNBC', 'https://www.cnbc.com/id/10000664/device/rss/rss.html'],
  ['Financial Times', 'https://www.ft.com/markets?format=rss'],
  ['Financial Times', 'https://www.ft.com/global-economy?format=rss'],
  ['New York Times', 'https://rss.nytimes.com/services/xml/rss/nyt/Business.xml'],
  ['New York Times', 'https://rss.nytimes.com/services/xml/rss/nyt/Economy.xml'],
  ['Wall Street Journal', 'https://feeds.content.dowjones.io/public/rss/RSSMarketsMain'],   // WSJ's own feeds: steadier than Google News
  ['Wall Street Journal', 'https://feeds.content.dowjones.io/public/rss/socialeconomyfeed'],
  ['MarketWatch', 'https://feeds.content.dowjones.io/public/rss/mw_topstories'],
  ['AP', GN + encodeURIComponent('when:2d site:apnews.com (business OR economy OR markets OR stocks OR Fed)')],
  ['Reuters', GN + encodeURIComponent('when:2d site:reuters.com (markets OR economy OR stocks OR Fed OR business)')],
  ['Yahoo Finance', 'https://feeds.finance.yahoo.com/rss/2.0/headline?s=%5EGSPC,%5EDJI,%5EIXIC&region=US&lang=en-US'],
  ['Federal Reserve', 'https://www.federalreserve.gov/feeds/press_all.xml'],
  ['Investing.com', 'https://www.investing.com/rss/news_25.rss'],                 // stock market news
  ['The Economist', 'https://www.economist.com/finance-and-economics/rss.xml'],
];
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', hellip: '…', mdash: '—', ndash: '–', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“' };
const unent = (s) => String(s || '').replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
  if (e[0] !== '#') return ENT[e.toLowerCase()] ?? m;
  const c = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : +e.slice(1);
  return c > 0 && c < 0x110000 ? String.fromCodePoint(c) : m;
});
const clean = (s, n = 280) => {
  s = unent(unent(String(s || '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')).replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
  return s.length > n ? s.slice(0, n) + '…' : s;
};
const SUFFIX = /\s[-–|]\s(Reuters|AP News|The Associated Press|Associated Press|WSJ|The Wall Street Journal)\s*$/i;
const tag = (xml, t) => { const m = xml.match(new RegExp('<' + t + '(?:\\s[^>]*)?>([\\s\\S]*?)</' + t + '>')); return m ? m[1].trim() : ''; };

async function rssFeed(name, url) {
  const xml = await get(url, { text: true, timeout: 15000 });
  const via = url.includes('news.google.com') ? 'Google News' : name, out = [];
  for (const m of xml.matchAll(/<item[\s>][\s\S]*?<\/item>/g)) {
    const it = m[0], pd = clean(tag(it, 'pubDate'));
    const d = Date.parse(/^\d{4}-\d\d-\d\d \d\d:\d\d(:\d\d)?$/.test(pd) ? pd.replace(' ', 'T') + 'Z' : pd);   // Investing.com: UTC without a zone
    out.push({ title: clean(tag(it, 'title'), 220).replace(SUFFIX, ''), url: clean(tag(it, 'link'), 1000), source: name,
      time: Number.isFinite(d) ? new Date(d).toISOString() : null, summary: via === 'Google News' ? '' : clean(tag(it, 'description'), 240), feed: via });
    if (out.length >= 12) break;
  }
  if (!out.length) throw new Error('no items');
  return out;
}

function rssTask(part) {   // the 16 feeds in two halves, so one run stays small
  const feeds = RSS.filter((_, i) => i % 2 === part);
  return async (env, st) => {
    const res = await Promise.allSettled(feeds.map(([n, u]) => rssFeed(n, u)));
    const items = [], bad = [];
    res.forEach((x, i) => (x.status === 'fulfilled' ? items.push(...x.value) : bad.push(`${feeds[i][0]} (${String(x.reason && x.reason.message).slice(0, 50)})`)));
    if (items.length) st.data['rss' + part] = { at: Date.now(), items };   // keep the last good headlines when every feed fails
    if (!items.length) throw new Error('all feeds failed: ' + bad.join('; '));
    return `${feeds.length - bad.length} of ${feeds.length} feeds` + (bad.length ? '; failed ' + bad.join(', ') : '');
  };
}

async function finnhubNews(env, st) {
  const j = await get('https://finnhub.io/api/v1/news?category=general&token=' + encodeURIComponent(env.FINNHUB_API_KEY));
  if (!Array.isArray(j)) throw new Error((j && j.error) || 'unexpected reply');
  const items = j.filter((n) => n.headline).slice(0, 60).map((n) => ({ title: unent(n.headline).trim(), url: n.url, source: (n.source || 'Finnhub').trim(),
    time: n.datetime ? new Date(n.datetime * 1000).toISOString() : null, summary: clean(n.summary, 240) }));
  st.data.finnhub = { at: Date.now(), items };
  return `${items.length} headlines`;
}

function newsSection(st) {
  const parts = ['finnhub', 'rss0', 'rss1'].map((k) => st.data[k]).filter(Boolean);
  if (!parts.length) return null;
  const seen = new Set(), keep = [];
  for (const n of parts.flatMap((p) => p.items)) {
    const k = (n.title || '').toLowerCase().replace(/\W+/g, '').slice(0, 80);
    if (!k || seen.has(k) || !/^https?:\/\//.test(n.url || '')) continue;
    seen.add(k); keep.push(n);
  }
  if (!keep.length) return null;
  keep.sort((a, b) => (b.time || '').localeCompare(a.time || ''));
  return { at: Math.max(...parts.map((p) => p.at)), data: keep.slice(0, 120) };
}

// ================================================================================================
// Forex Factory calendar (this week; actuals appear as data is released)
// ================================================================================================
async function forexFactory(env, st) {
  const j = await get('https://nfs.faireconomy.media/ff_calendar_thisweek.json');
  if (!Array.isArray(j)) throw new Error('unexpected reply');
  const events = j.map((e) => ({ time: e.date, country: e.country, title: e.title, impact: e.impact,
    forecast: e.forecast || null, previous: e.previous || null, actual: e.actual || null }));
  st.data.ff = { at: Date.now(), events };
  return `${events.length} events, ${events.filter((e) => e.actual).length} with actual`;
}

// ================================================================================================
// FedWatch-style FOMC probabilities (port of tools/fedwatch.py)
// ================================================================================================
const MON = { Jan: 1, Feb: 2, Mar: 3, Apr: 4, May: 5, Jun: 6, Jul: 7, Aug: 8, Sep: 9, Oct: 10, Nov: 11, Dec: 12 };
async function fomcDates() {
  const page = await get('https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm', { text: true });
  const heads = [...page.matchAll(/(\d{4}) FOMC Meetings/g)], out = [];
  heads.forEach((h, i) => {
    const year = +h[1], body = page.slice(h.index + h[0].length, i + 1 < heads.length ? heads[i + 1].index : page.length);
    for (const mm of body.matchAll(/fomc-meeting__month[^>]*>\s*(?:<strong>)?([A-Za-z/]+)(?:<\/strong>)?\s*<[\s\S]*?fomc-meeting__date[^>]*>\s*([\d\-–]+)(\*?)/g)) {
      const parts = mm[1].split('/').map((x) => x.slice(0, 1).toUpperCase() + x.slice(1, 3).toLowerCase()), days = mm[2].split(/[-–]/);
      if (!parts.every((p) => MON[p]) || !/^\d+$/.test(days[days.length - 1])) continue;
      const last = +days[days.length - 1], mon = days.length > 1 && /^\d+$/.test(days[0]) && last < +days[0] ? MON[parts[parts.length - 1]] : MON[parts[0]];
      out.push(`${year}-${String(mon).padStart(2, '0')}-${String(last).padStart(2, '0')}`);
    }
  });
  if (!out.length) throw new Error('no meeting dates found on the Fed calendar page');
  return [...new Set(out)].sort();
}

async function yahooClose(sym) {
  const j = await get('https://query1.finance.yahoo.com/v8/finance/chart/' + encodeURIComponent(sym) + '?interval=1d&range=10d', { timeout: 15000 });
  const x = j.chart.result[0], cl = ((x.indicators || {}).quote || [{}])[0].close || [];
  for (let k = cl.length - 1; k >= 0; k--) if (cl[k] != null) return cl[k];
  return fnum((x.meta || {}).regularMarketPrice);
}

async function fedwatch(env, st) {
  const today = etDate();
  if (!st.fomc || !st.fomc.dates || Date.now() - st.fomc.at > 7 * 864e5) {
    try { st.fomc = { at: Date.now(), dates: await fomcDates() }; }
    catch (e) { if (!st.fomc) throw new Error('FOMC calendar: ' + e.message); }
  }
  const ffj = await get('https://markets.newyorkfed.org/api/rates/unsecured/effr/last/1.json');
  const x = ffj.refRates[0], ff = { effr: +x.percentRate, date: x.effectiveDate, lo: +x.targetRateFrom, hi: +x.targetRateTo };
  const mts = st.fomc.dates.filter((d) => d >= today).slice(0, 8);
  if (!mts.length) throw new Error('no upcoming FOMC dates');
  const ym = (d) => d.slice(0, 7), nextM = (p) => { let [y, m] = p.split('-').map(Number); m++; if (m > 12) { y++; m = 1; } return `${y}-${String(m).padStart(2, '0')}`; };
  const months = [];
  for (let p = ym(today), end = nextM(ym(mts[mts.length - 1])); p <= end; p = nextM(p)) months.push(p);
  const sym = (p) => `ZQ${'FGHJKMNQUVXZ'[+p.slice(5) - 1]}${p.slice(2, 4)}.CBT`;
  const px = {};
  await Promise.all(months.map((p) => yahooClose(sym(p)).then((v) => { if (v) px[p] = v; }, () => {})));
  if (!Object.keys(px).length) throw new Error('no fed funds futures prices');
  const avg = Object.fromEntries(Object.entries(px).map(([p, v]) => [p, r(100 - v, 4)]));
  const mtMonth = new Set(mts.map(ym));
  let rStart = ff.effr, dist = { 0: 1 };
  const out = [], notes = [];
  for (const m of mts) {
    const p = ym(m), nx = nextM(p), N = new Date(Date.UTC(+p.slice(0, 4), +p.slice(5), 0)).getUTCDate(), D = +m.slice(8);
    let rEnd;
    if (nx in avg && !mtMonth.has(nx)) rEnd = avg[nx];
    else if (p in avg && N - D > 0) rEnd = (avg[p] * N - rStart * D) / (N - D);
    else { notes.push('missing contract for ' + p); break; }
    const xs = (rEnd - rStart) / 0.25, k = Math.floor(xs), frac = xs - k, nw = {};
    for (const [s, pr] of Object.entries(dist)) for (const [step, w] of [[k, 1 - frac], [k + 1, frac]]) if (w > 1e-9) nw[+s + step] = (nw[+s + step] || 0) + pr * w;
    dist = Object.fromEntries(Object.entries(nw).filter(([, v]) => v > 0.0005));
    const tot = Object.values(dist).reduce((a, b) => a + b, 0);
    for (const s in dist) dist[s] /= tot;
    const steps = Object.keys(dist).map(Number).sort((a, b) => a - b);
    out.push({ date: m, implied_rate: r(rEnd, 3), chg_bp_vs_now: r((rEnd - ff.effr) * 100, 1), move_bp: r((rEnd - rStart) * 100, 1),
      p_cut: r(steps.filter((s) => s < 0).reduce((a, s) => a + dist[s], 0), 4), p_hold: r(dist[0] || 0, 4),
      p_hike: r(steps.filter((s) => s > 0).reduce((a, s) => a + dist[s], 0), 4),
      probs: steps.map((s) => ({ lo: r(ff.lo + 0.25 * s, 2), hi: r(ff.hi + 0.25 * s, 2), steps: s, p: r(dist[s], 4) })) });
    rStart = rEnd;
  }
  st.data.fedwatch = { at: Date.now(), data: { effr: ff.effr, effr_date: ff.date, range: [ff.lo, ff.hi], spread_to_mid: r(ff.effr - (ff.lo + ff.hi) / 2, 3),
    contracts: months.map((p) => ({ month: p, symbol: sym(p), price: px[p] ?? null, implied: avg[p] ?? null })), meetings: out,
    source: 'Fed funds futures (CBOT, via Yahoo Finance) · EFFR: New York Fed · dates: Federal Reserve',
    method: 'CME FedWatch-style: implied post-meeting rate from 30-day fed funds futures, split between adjacent 25 bp outcomes and chained across meetings. Approximation, not CME data.' } };
  return `${out.length} meetings, ${Object.keys(px).length} of ${months.length} contracts priced` + (notes.length ? '; ' + notes.join('; ') : '');
}

// ================================================================================================
// U.S. Treasury official par yield curve
// ================================================================================================
const TENORS = [['1 Mo', '1M', 1 / 12], ['2 Mo', '2M', 2 / 12], ['3 Mo', '3M', 0.25], ['4 Mo', '4M', 1 / 3], ['6 Mo', '6M', 0.5], ['1 Yr', '1Y', 1], ['2 Yr', '2Y', 2],
  ['3 Yr', '3Y', 3], ['5 Yr', '5Y', 5], ['7 Yr', '7Y', 7], ['10 Yr', '10Y', 10], ['20 Yr', '20Y', 20], ['30 Yr', '30Y', 30]];
async function treasury(env, st) {
  const today = etDate(), years = [...new Set([+today.slice(0, 4), +addDays(today, -45).slice(0, 4)])].sort();
  const byDate = {};
  for (const yr of years) {
    const csv = await get('https://home.treasury.gov/resource-center/data-chart-center/interest-rates/daily-treasury-rates.csv/' +
      `${yr}/all?type=daily_treasury_yield_curve&field_tdr_date_value=${yr}&page&_format=csv`, { text: true, timeout: 30000 });
    const lines = csv.trim().split(/\r?\n/).map((l) => l.split(',').map((c) => c.replace(/^"|"$/g, '').trim()));
    const head = lines[0];
    for (const l of lines.slice(1)) {
      const [mm, dd, yy] = (l[0] || '').split('/');
      if (!yy) continue;
      const row = { date: `${yy}-${mm.padStart(2, '0')}-${dd.padStart(2, '0')}` };
      head.forEach((h, i) => { if (i) row[h] = fnum(l[i]); });
      byDate[row.date] = row;
    }
  }
  const df = Object.values(byDate).sort((a, b) => b.date.localeCompare(a.date));
  if (df.length < 2) throw new Error('no curve data');
  const cur = df[0], prev = df[1], month = df.find((x) => x.date <= addDays(cur.date, -30)) || df[df.length - 1];
  const points = TENORS.filter(([c]) => cur[c] != null).map(([c, t, y]) => ({ tenor: t, years: r(y, 4), y: r(cur[c], 3), prev_y: r(prev[c], 3), month_y: r(month[c], 3) }));
  st.data.treasury = { at: Date.now(), data: { date: cur.date, prev_date: prev.date, month_date: month.date, points, source: 'U.S. Treasury daily par yield curve' } };
  return 'curve ' + cur.date;
}

// ================================================================================================
// Massive /fed/v1 (port of tools/massive.py): funding conditions, full economy, headline indicators
// ================================================================================================
async function massiveGet(env, path, params) {
  const qs = new URLSearchParams({ ...params, apiKey: env.MASSIVE_API_KEY }).toString();
  let last;
  for (const host of ['https://api.massive.com', 'https://api.polygon.io']) {   // same API; polygon.io is the old name
    try {
      const j = await get(`${host}${path}?${qs}`, { timeout: 25000 });
      if (!['OK', 'DELAYED', undefined].includes(j.status)) throw new Error(`${path}: ${j.message || j.error || j.status}`);
      return j.results || [];
    } catch (e) { last = e; if (/^HTTP|^\//.test(e.message)) break; }   // the API answered: don't try the other host
  }
  throw last;
}
const series = (rows, f) => rows.filter((x) => x[f] != null).map((x) => [x.date, +x[f]]);   // rows newest first
function yoy(d, i) {
  if (i >= d.length) return null;
  const y = +d[i][0].slice(0, 4), m = d[i][0].slice(5, 7), back = d.slice(i).find(([dd]) => dd.startsWith(`${y - 1}-${m}`));
  return back ? (d[i][1] / back[1] - 1) * 100 : null;
}
const desc = (rows) => [...rows].sort((a, b) => b.date.localeCompare(a.date));
const latest = (rows, f, skip = 0) => { const d = rows.filter((x) => x[f] != null); return d.length > skip ? [d[skip].date, d[skip][f]] : [null, null]; };

const FUNDING = [  // field, label, kind, p25, p75, volume field, note
  ['effective_fed_funds_rate', 'Effective fed funds (EFFR)', 'rate', null, null, 'effective_fed_funds_volume', 'Unsecured interbank'],
  ['interest_on_reserve_balances', 'Interest on reserves (IORB)', 'rate', null, null, null, 'Fed administered rate'],
  ['secured_overnight_financing_rate', 'SOFR', 'rate', 'sofr_25th_percentile', 'sofr_75th_percentile', 'sofr_volume', 'Treasury repo, broad'],
  ['tri_party_general_collateral_rate', 'Tri-party GC (TGCR)', 'rate', 'tgcr_25th_percentile', 'tgcr_75th_percentile', 'tri_party_general_collateral_volume', 'Tri-party repo'],
  ['overnight_bank_funding_rate', 'Overnight bank funding (OBFR)', 'rate', 'obfr_25th_percentile', 'obfr_75th_percentile', 'obfr_volume', 'Fed funds + eurodollar'],
  ['financial_commercial_paper_90d_rate', '90d AA financial CP', 'rate', null, null, null, 'Discount basis'],
  ['nonfinancial_commercial_paper_90d_rate', '90d AA nonfinancial CP', 'rate', null, null, null, 'Discount basis'],
  ['fed_overnight_reverse_repo_treasury_amount', 'Fed ON reverse repo (RRP)', 'amount', null, null, null, '$bn, cash parked at the Fed'],
  ['fed_overnight_repo_treasury_amount', 'Fed overnight repo', 'amount', null, null, null, '$bn, Fed lending to dealers'],
];
function fundingTable(rows) {
  rows = desc(rows);
  const out = [];
  for (const [f, name, kind, p25, p75, vol, note] of FUNDING) {
    const [d0, v0] = latest(rows, f), [, v1] = latest(rows, f, 1);
    if (v0 == null) continue;
    const back = (n) => { const x = rows.find((z) => z[f] != null && z.date <= addDays(d0, -n)); return x ? x[f] : null; };
    const wk = back(7), mo = back(30), k = kind === 'rate' ? 100 : 1, r0 = rows.find((z) => z.date === d0);
    out.push({ id: f, name, kind, value: v0, date: d0, note, chg_1d: v1 == null ? null : r((v0 - v1) * k, 2), chg_1w: wk == null ? null : r((v0 - wk) * k, 2),
      chg_1m: mo == null ? null : r((v0 - mo) * k, 2), p25: p25 ? r0[p25] ?? null : null, p75: p75 ? r0[p75] ?? null : null, volume: vol ? r0[vol] ?? null : null });
  }
  const [dl, lo] = latest(rows, 'fed_funds_target_lower'), [, hi] = latest(rows, 'fed_funds_target_upper');
  const tr = rows.filter((z) => z.fed_funds_target_lower != null).map((z) => [z.date, z.fed_funds_target_lower, z.fed_funds_target_upper]);
  let move = null;
  for (let i = 0; i + 1 < tr.length; i++) {
    const a = tr[i], b = tr[i + 1];
    if (a[1] !== b[1] || a[2] !== b[2]) { move = { date: a[0], from: [b[1], b[2]], to: [a[1], a[2]], bp: Math.round((a[2] - b[2]) * 100) }; break; }
  }
  const v = Object.fromEntries(out.map((x) => [x.id, x.value]));
  const sp = (a, b) => (a in v && b in v ? r((v[a] - v[b]) * 100, 1) : null);
  return { date: dl, range: lo != null ? [lo, hi] : null, last_move: move, rows: out,
    spreads: { sofr_iorb: sp('secured_overnight_financing_rate', 'interest_on_reserve_balances'), effr_iorb: sp('effective_fed_funds_rate', 'interest_on_reserve_balances'),
      sofr_effr: sp('secured_overnight_financing_rate', 'effective_fed_funds_rate'), cp_sofr: sp('financial_commercial_paper_90d_rate', 'secured_overnight_financing_rate') } };
}

function economyTable(inf, exp, lab, ylds) {
  const out = [];
  const add = (group, name, value, unit, date, prev, note) => {
    if (value == null || !Number.isFinite(value)) return;
    out.push({ group, name, value: r(value, 3), unit, date, prev: prev == null ? null : r(prev, 3), chg: prev == null ? null : r(value - prev, 3), note });
  };
  const levelYoy = (rows, f, group, name, note, unit = '', mom = false) => {
    const d = series(rows, f);
    if (!d.length) return;
    add(group, name + ' (YoY)', yoy(d, 0), '%', d[0][0], yoy(d, 1), note);
    if (mom && d.length > 2) add(group, name + ' (MoM)', (d[0][1] / d[1][1] - 1) * 100, '%', d[0][0], (d[1][1] / d[2][1] - 1) * 100, note);
    add(group, name + ' (level)', d[0][1], unit, d[0][0], d.length > 1 ? d[1][1] : null, !unit ? 'index' : note);
  };
  [inf, exp, lab, ylds] = [inf, exp, lab, ylds].map(desc);
  levelYoy(inf, 'cpi', 'Inflation', 'CPI', 'BLS CPI-U, all items, NSA', '', true);
  levelYoy(inf, 'cpi_core', 'Inflation', 'Core CPI', 'BLS, ex food and energy', '', true);
  levelYoy(inf, 'pce', 'Inflation', 'PCE price index', 'BEA', '', true);
  levelYoy(inf, 'pce_core', 'Inflation', 'Core PCE', "BEA, the Fed's target measure", '', true);
  let d = series(inf, 'pce_spending');
  if (d.length > 2) add('Inflation', 'Consumer spending (MoM)', (d[0][1] / d[1][1] - 1) * 100, '%', d[0][0], (d[1][1] / d[2][1] - 1) * 100,
    `BEA nominal PCE, $${(d[0][1] / 1000).toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}tn annualised`);
  for (const [f, name, note] of [['model_1_year', '1-year expected inflation', 'Cleveland Fed model'], ['model_5_year', '5-year expected inflation', 'Cleveland Fed model'],
    ['model_10_year', '10-year expected inflation', 'Cleveland Fed model'], ['model_30_year', '30-year expected inflation', 'Cleveland Fed model'],
    ['market_5_year', '5-year breakeven', 'Treasuries vs TIPS'], ['market_10_year', '10-year breakeven', 'Treasuries vs TIPS'],
    ['forward_years_5_to_10', '5y5y forward breakeven', 'Market, 5–10 years ahead']]) {
    d = series(exp, f); if (d.length) add('Inflation expectations', name, d[0][1], '%', d[0][0], d.length > 1 ? d[1][1] : null, note);
  }
  for (const [f, name, unit, note, k] of [['unemployment_rate', 'Unemployment rate', '%', 'BLS', 1], ['labor_force_participation_rate', 'Participation rate', '%', 'BLS', 1],
    ['job_openings', 'Job openings (JOLTS)', 'M', 'BLS, millions', 1000]]) {
    d = series(lab, f); if (d.length) add('Labor market', name, d[0][1] / k, unit, d[0][0], d.length > 1 ? d[1][1] / k : null, note);
  }
  d = series(lab, 'avg_hourly_earnings');
  if (d.length) {
    add('Labor market', 'Avg hourly earnings (YoY)', yoy(d, 0), '%', d[0][0], yoy(d, 1), 'BLS, private payrolls');
    add('Labor market', 'Avg hourly earnings', d[0][1], '$', d[0][0], d.length > 1 ? d[1][1] : null, 'USD per hour');
  }
  for (const [f, t] of [['yield_1_month', '1M'], ['yield_3_month', '3M'], ['yield_1_year', '1Y'], ['yield_2_year', '2Y'], ['yield_5_year', '5Y'], ['yield_10_year', '10Y'], ['yield_30_year', '30Y']]) {
    d = series(ylds, f); if (d.length) add('Treasury yields', `${t} Treasury`, d[0][1], '%', d[0][0], d.length > 1 ? d[1][1] : null, 'Fed H.15, constant maturity');
  }
  for (const [a, b, name] of [['yield_10_year', 'yield_2_year', '2s10s curve'], ['yield_10_year', 'yield_3_month', '3m10y curve']]) {
    const x = series(ylds, a), y = series(ylds, b);
    if (x.length && y.length && x[0][0] === y[0][0])
      add('Treasury yields', name, (x[0][1] - y[0][1]) * 100, 'bp', x[0][0], x.length > 1 && y.length > 1 ? (x[1][1] - y[1][1]) * 100 : null, 'Spread; negative = inverted');
  }
  return out;
}

function massiveIndicators(inf, lab, fund) {
  const out = [];
  const add = (name, value, unit, date, prev, note) => { if (value != null && Number.isFinite(value)) out.push({ name, value: r(value), unit, date, prev: prev == null ? null : r(prev), note, src: 'Massive' }); };
  [inf, lab, fund] = [inf, lab, fund].map(desc);
  for (const [f, name, note] of [['cpi', 'CPI inflation (YoY)', 'BLS CPI-U, all items'], ['cpi_core', 'Core CPI (YoY)', 'BLS, ex food and energy'],
    ['pce', 'PCE inflation (YoY)', 'BEA PCE price index'], ['pce_core', 'Core PCE (YoY)', "BEA, the Fed's target measure"]]) {
    const d = series(inf, f); if (d.length) add(name, yoy(d, 0), '%', d[0][0], yoy(d, 1), note);
  }
  let d = series(lab, 'unemployment_rate'); if (d.length) add('Unemployment rate', d[0][1], '%', d[0][0], d.length > 1 ? d[1][1] : null, 'BLS');
  d = series(lab, 'avg_hourly_earnings'); if (d.length) add('Avg hourly earnings (YoY)', yoy(d, 0), '%', d[0][0], yoy(d, 1), 'BLS, private payrolls');
  d = series(lab, 'job_openings'); if (d.length) add('Job openings (JOLTS)', d[0][1] / 1000, 'M', d[0][0], d.length > 1 ? d[1][1] / 1000 : null, 'BLS, millions');
  d = series(fund, 'effective_fed_funds_rate'); if (d.length) add('Fed funds effective rate', d[0][1], '%', d[0][0], d.length > 1 ? d[1][1] : null, 'NY Fed, daily');
  const lo = series(fund, 'fed_funds_target_lower'), hi = series(fund, 'fed_funds_target_upper');
  if (lo.length && hi.length && lo[0][0] === hi[0][0])
    out.push({ name: 'Fed funds target range', value: r(hi[0][1]), unit: '%', date: hi[0][0], prev: null, note: `${lo[0][1].toFixed(2)}–${hi[0][1].toFixed(2)}%`, range: [lo[0][1], hi[0][1]], src: 'Massive' });
  return out;
}

async function massiveEconomy(env, st) {   // 5 calls: within the free plan's 5 a minute
  const since = addDays(etDate(), -200);
  const fund = await massiveGet(env, '/fed/v1/funding-conditions', { 'date.gte': since, sort: 'date.desc', limit: 300 });
  const inf = await massiveGet(env, '/fed/v1/inflation', { sort: 'date.desc', limit: 16 });
  const exp = await massiveGet(env, '/fed/v1/inflation-expectations', { sort: 'date.desc', limit: 4 });
  const lab = await massiveGet(env, '/fed/v1/labor-market', { sort: 'date.desc', limit: 16 });
  const ylds = await massiveGet(env, '/fed/v1/treasury-yields', { sort: 'date.desc', limit: 10 });
  const data = { funding: fundingTable(fund), economy: economyTable(inf, exp, lab, ylds), source: 'Massive /fed/v1 (FRED, NY Fed, BLS, BEA, Cleveland Fed)' };
  const items = massiveIndicators(inf, lab, fund);
  st.data.massive = { at: Date.now(), data, items };
  return `funding rows ${data.funding.rows.length}, economy series ${data.economy.length}, indicators ${items.length}`;
}

// ================================================================================================
// Alpha Vantage: the indicators Massive doesn't have (payrolls, retail sales, GDP)
// ================================================================================================
async function alphaVantage(env, st) {
  let calls = 0;
  const av = async (params) => {
    if (calls++) await sleep(15000);          // the free key refuses calls sent back to back (and allows 5 a minute)
    const j = await get('https://www.alphavantage.co/query?' + new URLSearchParams({ ...params, apikey: env.ALPHAVANTAGE_API_KEY }), { timeout: 40000 });
    const msg = j.Information || j.Note || j['Error Message'];
    if (msg && Object.keys(j).length === 1) throw new Error(String(msg).slice(0, 140));
    const d = (j.data || []).filter((x) => !['.', '', null, undefined].includes(x.value)).map((x) => [x.date, +x.value]);
    if (!d.length) throw new Error(params.function + ': empty');
    return d;
  };
  const items = [], failed = [];
  const add = (name, value, unit, date, prev, note) => items.push({ name, value: r(value), unit, date, prev: prev == null ? null : r(prev), note, src: 'Alpha Vantage' });
  for (const [name, fn] of [
    ['Nonfarm payrolls (change)', async () => { const d = await av({ function: 'NONFARM_PAYROLL' }); if (d.length > 2) add('Nonfarm payrolls (change)', d[0][1] - d[1][1], 'K', d[0][0], d[1][1] - d[2][1], 'BLS, thousands'); }],
    ['Retail sales (MoM)', async () => { const d = await av({ function: 'RETAIL_SALES' }); if (d.length > 2) add('Retail sales (MoM)', (d[0][1] / d[1][1] - 1) * 100, '%', d[0][0], (d[1][1] / d[2][1] - 1) * 100, 'Census'); }],
    ['Real GDP (QoQ, annualized)', async () => { const d = await av({ function: 'REAL_GDP', interval: 'quarterly' }); if (d.length > 2) add('Real GDP (QoQ, annualized)', ((d[0][1] / d[1][1]) ** 4 - 1) * 100, '%', d[0][0], ((d[1][1] / d[2][1]) ** 4 - 1) * 100, 'BEA'); }],
  ]) {
    try { await fn(); } catch (e) { failed.push(`${name}: ${e.message.slice(0, 80)}`); if (/rate limit|requests per day|premium/i.test(e.message)) break; }
  }
  if (!items.length) throw new Error(failed.join('; ') || 'no data');
  const old = (st.data.av || {}).items || [];
  st.data.av = { at: Date.now(), items: [...items, ...old.filter((o) => !items.some((i) => i.name === o.name))] };
  return `${items.length} series` + (failed.length ? '; failed ' + failed.join('; ') : '');
}

const ORDER = ['CPI inflation (YoY)', 'Core CPI (YoY)', 'PCE inflation (YoY)', 'Core PCE (YoY)', 'Unemployment rate', 'Nonfarm payrolls (change)',
  'Avg hourly earnings (YoY)', 'Job openings (JOLTS)', 'Retail sales (MoM)', 'Real GDP (QoQ, annualized)', 'Fed funds effective rate', 'Fed funds target range'];
function indicatorSection(st) {
  const m = st.data.massive, a = st.data.av;
  const items = [...((m && m.items) || [])];
  for (const i of (a && a.items) || []) if (!items.some((x) => x.name === i.name)) items.push(i);
  if (!items.length) return null;
  const pos = (n) => { const i = ORDER.indexOf(n); return i < 0 ? 99 : i; };
  items.sort((x, y) => pos(x.name) - pos(y.name));
  const at = Math.max((m && m.at) || 0, (a && a.at) || 0);
  return { at, data: { items, saved: iso(at), source: [...new Set(items.map((i) => i.src))].sort().join(' + ') + ' economic data (BLS, BEA, Census, Federal Reserve)' } };
}

// ================================================================================================
// Eulerpool credit (port of tools/eulerpool.py + tools/cds.py)
// ================================================================================================
const G10 = [['US', 'United States'], ['GB', 'United Kingdom'], ['DE', 'Germany'], ['FR', 'France'], ['IT', 'Italy'], ['JP', 'Japan'],
  ['CA', 'Canada'], ['BE', 'Belgium'], ['NL', 'Netherlands'], ['SE', 'Sweden'], ['CH', 'Switzerland']];
const toBp = (vals) => { const top = Math.max(0, ...vals.filter((v) => v != null).map(Math.abs)); return top < 1 ? 10000 : top < 100 ? 100 : 1; };
function histAgo(hist, s, date, days) {
  const cut = addDays(date, -days), oldest = addDays(date, -(days * 2 + 3));
  const d = Object.keys(hist).sort().reverse().find((k) => k >= oldest && k <= cut && hist[k][s] != null);
  return d ? hist[d][s] : null;
}
function histTrend(hist, s, n = 26) {
  const pts = Object.keys(hist).sort().filter((d) => hist[d][s] != null).slice(-n).map((d) => [d, r(hist[d][s], 2)]);
  return pts.length > 1 ? pts : null;
}

function sovereign(rows, today, st) {
  if (!Array.isArray(rows)) rows = (rows && (rows.data || rows.results || rows.countries)) || [];
  rows = rows.filter((x) => x && typeof x === 'object');
  const by = {};
  for (const x of rows) for (const k of [x.code2, x.code3, (x.country || '').toLowerCase()]) if (k) by[String(k).length <= 3 ? String(k).toUpperCase() : k] = x;
  const hasDs = rows.some((x) => fnum(x.default_spread) != null);
  const field = hasDs ? 'default_spread' : 'country_risk_premium';   // Eulerpool leaves default_spread empty: use the country risk premium
  const kk = toBp(rows.map((x) => fnum(x[field]))), kCrp = toBp(rows.map((x) => fnum(x.country_risk_premium)));
  const kErp = Math.max(0, ...rows.map((x) => Math.abs(fnum(x.equity_risk_premium) || 0))) >= 1 ? 1 : 100;
  const date = String(rows.map((x) => x.date || x.updated_at || x.as_of).find(Boolean) || today).slice(0, 10);
  const row = (c2, name) => by[c2] || by[name.toLowerCase()] || (c2 === 'GB' ? by.UK : null);
  const vals = {};
  for (const [c2, name] of G10) { const x = row(c2, name); if (x && fnum(x[field]) != null) vals[c2] = r(fnum(x[field]) * kk, 1); }
  const hk = 'sov_' + field, hist = (st.hist[hk] = st.hist[hk] || {});
  if (Object.keys(vals).length) hist[date] = vals;
  for (const d of Object.keys(hist).sort().slice(0, -150)) delete hist[d];
  return G10.map(([c2, name]) => {
    const x = row(c2, name), v = vals[c2] ?? null, w = histAgo(hist, c2, date, 6), mo = histAgo(hist, c2, date, 28);
    return { name, code: c2, rating: x ? x.rating ?? null : null, value_bp: v, chg_1w_bp: v == null || w == null ? null : r(v - w, 1),
      chg_1m_bp: v == null || mo == null ? null : r(v - mo, 1),
      crp_bp: x && fnum(x.country_risk_premium) != null ? r(fnum(x.country_risk_premium) * kCrp, 1) : null,
      erp_pct: x && fnum(x.equity_risk_premium) != null ? r(fnum(x.equity_risk_premium) * kErp, 2) : null,
      trend: histTrend(hist, c2), as_of: date, missing: x ? null : 'not in Eulerpool country list', basis: field };
  });
}

function spreads(j) {
  if (j && !Array.isArray(j) && Array.isArray(j.data)) j = j.data;
  if (!Array.isArray(j)) return [];
  const out = [];
  for (const x of j) {
    if (!x || !Array.isArray(x.data)) continue;
    const id = x.seriesId || x.series_id || x.id || x.name, title = x.name || x.title || id, cat = x.category || '';
    if (/yield_curve|money_market|ted/.test(`${cat} ${id} ${title}`.toLowerCase())) continue;   // not corporate credit
    const pts = x.data.map((p) => [String(p.date || '').slice(0, 10), fnum(p.value)]).filter(([d, v]) => d && v != null).sort((a, b) => a[0].localeCompare(b[0]));
    if (!pts.length) continue;
    const [d0, v0] = pts[pts.length - 1], k = Math.abs(v0) < 30 ? 100 : 1;   // FRED OAS is in percent: show bp
    const ago = (days) => { const lo = addDays(d0, -(days * 2 + 3)), hi = addDays(d0, -days); const p = [...pts].reverse().find(([d]) => d >= lo && d <= hi); return p ? p[1] : null; };
    const prev = pts.length > 1 ? pts[pts.length - 2][1] : null, w = ago(6), mo = ago(28);
    out.push({ id, name: title, category: cat, value_bp: r(v0 * k, 1), as_of: d0, chg_bp: prev == null ? null : r((v0 - prev) * k, 1),
      chg_1w_bp: w == null ? null : r((v0 - w) * k, 1), chg_1m_bp: mo == null ? null : r((v0 - mo) * k, 1),
      trend: pts.length > 1 ? pts.slice(-60).map(([d, v]) => [d, r(v * k, 1)]) : null });
  }
  const order = ['investment', 'aaa', 'aa', 'a', 'bbb', 'baa', 'high', 'bb', 'b', 'ccc'];
  const rank = (x) => { const s = ` ${String(x.name).toLowerCase()} ${String(x.category).toLowerCase()} `, i = order.findIndex((o) => s.includes(o)); return i < 0 ? 99 : i; };
  return out.sort((a, b) => rank(a) - rank(b));
}

function horizons(v) {
  const out = {};
  if (Array.isArray(v)) {
    for (const x of v) {
      if (!x || typeof x !== 'object') continue;
      const yrs = ['years', 'horizon', 'horizonYears', 't', 'year', 'tenor'].map((k) => x[k]).find((z) => z != null);
      const p = ['probability', 'cumulativeDefaultProbability', 'pd', 'value'].map((k) => fnum(x[k])).find((z) => z != null);
      const m = yrs != null ? String(yrs).match(/(\d+)/) : null;
      if (m && p != null) out[m[1] + 'Y'] = p;
    }
  } else if (v && typeof v === 'object') {
    for (const [k, x] of Object.entries(v)) { const m = String(k).match(/(\d+)/); if (m && fnum(x) != null) out[m[1] + 'Y'] = fnum(x); }
  } else if (fnum(v) != null) out['5Y'] = fnum(v);
  return out;
}
function defaultProbs(j) {
  if (!j || !Array.isArray(j.buckets)) throw new Error('no buckets in the reply');
  const rows = [];
  for (const x of j.buckets) {
    if (!x || typeof x !== 'object') continue;
    let hz = horizons(x.cumulativeDefaultProbability);
    if (!Object.keys(hz).length && fnum(x.annualHazardRate) != null) hz = { '1Y': 1 - Math.exp(-fnum(x.annualHazardRate)) };
    const vals = Object.values(hz), scale = vals.length && Math.max(...vals.map(Math.abs)) <= 1 ? 100 : 1;
    let b = String(x.bucket || x.seriesName || '').replace(/_/g, ' ').trim();
    b = b.length <= 4 ? b.toUpperCase() : b[0].toUpperCase() + b.slice(1);
    const hr = fnum(x.annualHazardRate);
    rows.push({ bucket: b, series: x.seriesName || x.seriesId || null, spread_bp: fnum(x.oasBps), hazard_pct: hr == null ? null : r(hr * (Math.abs(hr) <= 1 ? 100 : 1), 2),
      as_of: String(x.asOf || '').slice(0, 10) || null,
      horizons: Object.fromEntries(Object.entries(hz).sort((a, c) => parseInt(a[0], 10) - parseInt(c[0], 10)).map(([h, p]) => [h, r(p * scale, 2)])) });
  }
  return { rows, recovery: fnum(j.recoveryRate) ?? 0.4, model: j.model ?? null };
}

async function eulerpool(env, st) {
  const ep = (path, params = {}) => get(`https://api.eulerpool.com${path}?` + new URLSearchParams({ ...params, token: env.EULERPOOL_API_KEY }), { timeout: 30000 });
  st.hist = st.hist || {};
  if (!st.hist.seeded) {                     // once: start the 1W / 1M history from the GitHub build's trend lines
    st.hist.seeded = true;
    try {
      const c = (await get(env.SNAPSHOT_URL || SNAPSHOT_URL, { timeout: 15000 })).cds || {};
      const hk = 'sov_' + (c.sovereign_basis || 'country_risk_premium'), h = (st.hist[hk] = st.hist[hk] || {});
      for (const x of c.sovereign || []) for (const [d, v] of x.trend || []) (h[d] = h[d] || {})[x.code] = v;
    } catch (e) { /* history starts empty */ }
  }
  const [cr, cs, dp] = await Promise.allSettled([ep('/api/1/macro/country-risk', { rated: 'true' }), ep('/api/1/macro/credit-spreads', { days: 90 }),
    ep('/api/1/fixed-income/default-probabilities')]);
  const errs = [], old = (st.data.eulerpool || {}).data || {};
  const take = (res, name, fn, prev) => {
    if (res.status !== 'fulfilled') { errs.push(`${name}: ${String(res.reason && res.reason.message).slice(0, 100)}`); return prev; }
    try { return fn(res.value); } catch (e) { errs.push(`${name}: could not read the reply (${e.message})`); return prev; }
  };
  const sov = take(cr, 'country_risk', (v) => sovereign(v, new Date().toISOString().slice(0, 10), st), old.sovereign || []);
  const spr = take(cs, 'credit_spreads', spreads, old.spreads || []);
  const dpr = take(dp, 'default_probabilities', defaultProbs, old.default_probabilities || null);
  const nSov = sov.filter((x) => x.value_bp != null).length, nPd = ((dpr || {}).rows || []).length;
  if (!nSov && !spr.length && !nPd) throw new Error(errs.join('; ') || 'no data');
  const basis = (sov[0] || {}).basis || null;
  st.data.eulerpool = { at: Date.now(), data: { source: 'Eulerpool', sovereign: sov, sovereign_basis: basis,
    sovereign_source: 'Eulerpool country risk (' + (basis === 'default_spread' ? 'default spread' : 'country risk premium') + ')',
    spreads: spr, default_probabilities: dpr, eulerpool_saved: new Date().toISOString() } };
  return `${nSov} sovereign spreads, ${spr.length} credit spread series, ${nPd} default-probability buckets` + (errs.length ? '; ' + errs.join('; ') : '');
}

// ================================================================================================
// Scheduler: one data job per run, most overdue first; everything saved in ONE KV value
// ================================================================================================
const TASKS = [  // minutes between runs, minutes before a retry after a failure, the secret it needs, the feed row it reports as
  { id: 'fh', every: 10, retry: 10, need: 'FINNHUB_API_KEY', run: finnhubNews, feed: ['finnhub_news', 'Finnhub market news'] },
  { id: 'rss0', every: 10, retry: 15, run: rssTask(0), feed: ['rss', 'Publisher RSS feeds'] },
  { id: 'rss1', every: 10, retry: 15, run: rssTask(1), feed: ['rss', 'Publisher RSS feeds'] },
  { id: 'ff', every: 60, retry: 20, run: forexFactory, feed: ['ff_thisweek', 'Forex Factory calendar'] },
  { id: 'fedwatch', every: 60, retry: 30, run: fedwatch, feed: ['fedwatch', 'Fed funds futures + NY Fed EFFR'] },
  { id: 'treasury', every: 120, retry: 60, run: treasury, feed: ['treasury', 'U.S. Treasury yield curve'] },
  { id: 'massive', every: 360, retry: 60, need: 'MASSIVE_API_KEY', run: massiveEconomy, feed: ['massive_economy', 'Massive funding conditions + economy'] },
  { id: 'av', every: 1440, retry: 360, need: 'ALPHAVANTAGE_API_KEY', run: alphaVantage, feed: ['av_indicators', 'Alpha Vantage economic data'] },
  { id: 'eulerpool', every: 720, retry: 180, need: 'EULERPOOL_API_KEY', run: eulerpool, feed: ['eulerpool', 'Eulerpool credit (sovereign spreads, credit spreads, default probabilities)'] },
];

// Optional EVERY_<ID> variables (minutes, e.g. EVERY_FH=2) shorten a job's interval; the local server (server/local.mjs) uses them.
const every = (t, env) => Math.max(1, Number(env['EVERY_' + t.id.toUpperCase()]) || t.every);

async function runTasks(env, st, n) {
  st.data = st.data || {}; st.status = st.status || {}; st.due = st.due || {}; st.hist = st.hist || {};
  const now = Date.now();
  for (const t of TASKS) if (t.need && !env[t.need]) st.status[t.id] = { ok: null, detail: `Worker secret ${t.need} not set`, at: now };
  for (const t of TASKS) if (st.due[t.id] && st.status[t.id] && st.status[t.id].ok) st.due[t.id] = Math.min(st.due[t.id], st.status[t.id].at + every(t, env) * 60000);
  const due = TASKS.filter((t) => (!t.need || env[t.need]) && (st.due[t.id] || 0) <= now).sort((a, b) => (st.due[a.id] || 0) - (st.due[b.id] || 0));
  for (const t of due.slice(0, n)) {
    try {
      const detail = await t.run(env, st);
      st.status[t.id] = { ok: true, detail: mask(detail, env).slice(0, 240), at: Date.now() };
      st.due[t.id] = now + every(t, env) * 60000;
    } catch (e) {
      st.status[t.id] = { ok: false, detail: mask((e && e.message) || e, env).slice(0, 240), at: Date.now() };
      st.due[t.id] = now + t.retry * 60000;
    }
  }
  return due.slice(0, n).map((t) => t.id);
}

function dataResponse(st) {
  const data = st.data || {}, status = st.status || {}, sec = {};
  const put = (k, x) => { if (x) sec[k] = { at: iso(x.at), data: x.data }; };
  put('news', newsSection({ data }));
  put('fedwatch', data.fedwatch);
  put('treasury', data.treasury);
  put('massive_economy', data.massive && { at: data.massive.at, data: { ...data.massive.data, saved: iso(data.massive.at) } });
  put('indicators', indicatorSection({ data }));
  put('cds', data.eulerpool);
  if (data.ff) sec.ff = { at: iso(data.ff.at), data: data.ff.events };
  const feeds = [], seen = {};
  for (const t of TASKS) {
    const s = status[t.id]; if (!s) continue;
    const [id, name] = t.feed;
    if (seen[id]) {                     // the two RSS halves -> one feed row
      const f = seen[id]; f.ok = !!(f.ok || s.ok);   // working if either half delivered (failures are listed in detail)
      f.detail += ' | ' + s.detail; f.at = iso(Math.max(Date.parse(f.at), s.at)); continue;
    }
    feeds.push((seen[id] = { group: 'Cloudflare Worker', id, name, ok: s.ok, detail: s.detail, at: iso(s.at) }));
  }
  if (data.massive) feeds.push({ group: 'Cloudflare Worker', id: 'massive_econ', name: 'Massive economic data', ok: true, detail: `${data.massive.items.length} series`, at: iso(data.massive.at) });
  return { generated_at: new Date().toISOString(), source: 'Cloudflare Worker', sections: sec, feeds,
    next_due: Object.fromEntries(Object.entries(st.due || {}).map(([k, v]) => [k, iso(v)])) };
}

// ================================================================================================
const MEM = { st: null, readAt: 0, it: null, inflight: null };
async function loadState(env) {
  return (await env.ITICK_KV.get('state', 'json')) ||
    { itick: await env.ITICK_KV.get('itick', 'json'), data: {}, status: {}, due: {}, hist: {} };   // first run after the upgrade
}
async function readState(env) {          // requests read what the scheduled run saved (memoised 10 s per copy of the Worker)
  if (MEM.st && Date.now() - MEM.readAt < 10000) return MEM.st;
  MEM.st = await loadState(env);
  MEM.readAt = Date.now();
  return MEM.st;
}
async function itickState(env) {
  if (env.ITICK_KV) return (await readState(env)).itick || { at: 0, quotes: {}, fetched: {}, errors: ['no scheduled run yet: add the cron trigger'] };
  const refresh = Math.max(30, Number(env.ITICK_REFRESH_SEC) || 120);   // fallback without KV
  if (MEM.inflight) { await MEM.inflight; return MEM.it; }
  if (MEM.it && Date.now() - MEM.it.at < refresh * 1000) return MEM.it;
  MEM.inflight = itickRound(env, MEM.it).then((x) => { MEM.it = x; }).finally(() => { MEM.inflight = null; });
  await MEM.inflight;
  return MEM.it;
}

export default {
  async scheduled(event, env, ctx) {
    if (!env.ITICK_KV) return;
    ctx.waitUntil((async () => {
      const st = await loadState(env);
      if (env.ITICK_API_KEY) st.itick = await itickRound(env, st.itick);
      await runTasks(env, st, Math.max(1, Number(env.DATA_TASKS_PER_RUN) || 1));
      await env.ITICK_KV.put('state', JSON.stringify(st));   // the run's only KV write
    })());
  },

  async fetch(req, env, ctx) {
    const origin = req.headers.get('Origin') || '';
    const cors = { 'Access-Control-Allow-Origin': ALLOW_ORIGINS.includes(origin) ? origin : ALLOW_ORIGINS[0], Vary: 'Origin', 'Cache-Control': 'no-store', 'Content-Type': 'application/json' };
    if (req.method === 'OPTIONS') return new Response(null, { headers: cors });
    const u = new URL(req.url);
    if (u.pathname.replace(/\/+$/, '') === '/stream') return finnhubStream(req, env, origin);
    if (u.pathname.replace(/\/+$/, '') === '/data') {
      if (!env.ITICK_KV) return new Response(JSON.stringify({ error: 'no KV namespace bound as ITICK_KV', sections: {}, feeds: [] }), { status: 503, headers: cors });
      return new Response(JSON.stringify(dataResponse(await readState(env))), { headers: cors });
    }
    const syms = [...new Set((u.searchParams.get('symbols') || '').split(',').map((s) => s.trim()).filter((s) => /^[\w^=.\-]{1,20}$/.test(s)))].slice(0, 120);
    const quotes = {}, errors = {}, sources = [];
    let it = null;
    if (env.ITICK_API_KEY && syms.some((s) => itickList(env).includes(s))) {
      try { it = await itickState(env); sources.push('iTick'); if (it.errors && it.errors.length) errors.itick = it.errors.join('; '); }
      catch (e) { errors.itick = e.message; }
    }
    const recent = (t) => Date.now() - (t || 0) < ITICK_FRESH_MS;
    const held = (s) => (it && it.quotes[s] && recent(it.fetched[s]) ? it.quotes[s] : null);     // iTick still answers with this price
    const fresh = (s) => { const q = held(s); return !!q && recent(Date.parse(q.time)); };       // and it traded recently; otherwise -> Yahoo
    const rest = syms.filter((s) => !fresh(s));
    syms.forEach((s) => { if (fresh(s)) quotes[s] = it.quotes[s]; });
    const yq = rest.slice(0, 40);                         // free plan: at most 50 outbound requests per call
    if (yq.length) sources.push('Yahoo');
    await Promise.all(yq.map((s) => yahoo(s).then((q) => {
      const h = held(s);                                  // quiet market: keep whichever price is newer
      quotes[s] = h && Date.parse(h.time) > (Date.parse(q.time) || 0) ? h : q;
    }, (e) => { errors[s] = e.message; if (held(s)) quotes[s] = held(s); })));
    return new Response(JSON.stringify({ quotes, errors, source: sources.join(' + ') || 'none', itick_round_age_s: it && it.at ? Math.round((Date.now() - it.at) / 1000) : null, itick_mode: env.ITICK_KV ? 'scheduled + KV' : 'in-request (add KV + cron for reliability)' }), { headers: cors });
  },
};
