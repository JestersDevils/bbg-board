// App settings and data locations. Edit freely.
window.MM_CONFIG = {
  // Free snapshot built by the GitHub Action (tools/fetch_data.py). Tried in order; the newest copy wins.
  snapshotUrls: ['data/market.json', 'https://jestersdevils.github.io/bbg-board/data/market.json'],
  defaults: { provider: 'snapshot', refreshSec: 300, refreshMode: 'market' },
  github: { repo: 'JestersDevils/bbg-board', workflow: 'pages.yml', ref: 'main' },
  cryptoApi: 'https://api.coingecko.com/api/v3',
  // Built-in Cloudflare Worker (worker/live-proxy.js). It serves live quotes (GET /live), relays the Finnhub stock stream
  // with its FINNHUB_API_KEY secret (wss /stream), and refreshes news, calendar actuals, FedWatch, the Treasury curve,
  // Massive and Eulerpool data (GET /data). No setup in the browser; the "Live quote proxy URL" in Settings overrides it.
  dataWorker: 'https://bbg-live.123glenlivett.workers.dev',
};
