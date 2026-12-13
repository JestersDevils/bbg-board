// Symbols, names and fixed assumptions. Edit freely.
window.MM_CONFIG = {
  // Free snapshot built by the GitHub Action (tools/fetch_data.py). Tried in order.
  snapshotUrls: ['data/market.json', 'https://jestersdevils.github.io/bbg-board/data/market.json'],
  // ---- Alpaca provider settings (optional source) ----
  groups: {
    indices: ['SPY', 'QQQ', 'DIA', 'IWM', 'VIXY'],
    sectors: ['XLK', 'XLC', 'XLY', 'XLF', 'XLI', 'XLV', 'XLE', 'XLB', 'XLP', 'XLU', 'XLRE'],
    megacaps: ['AAPL', 'MSFT', 'NVDA', 'AMZN', 'GOOGL', 'META', 'AVGO', 'TSLA'],
    treasuries: ['SHY', 'IEI', 'IEF', 'TLH', 'TLT'],
    fx: ['UUP', 'FXE', 'FXY', 'FXB', 'FXC', 'FXF'],
    commodities: ['GLD', 'SLV', 'PPLT', 'CPER', 'USO', 'BNO', 'UNG', 'UGA', 'CORN', 'WEAT', 'DBA', 'DBC'],
  },
  openSymbols: ['SPY', 'QQQ', 'DIA', 'IWM'],
  tape: ['SPY', 'QQQ', 'DIA', 'IWM', 'VIXY', 'UUP', 'TLT', 'GLD', 'USO', 'UNG', 'CPER'],
  // Approximate effective durations (years) used to turn Treasury ETF price moves into yield moves.
  treasuryBuckets: { SHY: ['1–3Y', 1.9], IEI: ['3–7Y', 4.3], IEF: ['7–10Y', 7.1], TLH: ['10–20Y', 11.6], TLT: ['20Y+', 16.0] },
  lineColors: { SPY: '#ffa028', QQQ: '#33ccff', DIA: '#e6e6e6', IWM: '#ff66cc' },
  names: {
    SPY: 'S&P 500', QQQ: 'Nasdaq 100', DIA: 'Dow Jones 30', IWM: 'Russell 2000', VIXY: 'VIX short-term futures',
    XLK: 'Technology', XLF: 'Financials', XLV: 'Health Care', XLY: 'Cons. Discretionary', XLC: 'Communication', XLI: 'Industrials',
    XLP: 'Cons. Staples', XLE: 'Energy', XLU: 'Utilities', XLB: 'Materials', XLRE: 'Real Estate',
    AAPL: 'Apple', MSFT: 'Microsoft', NVDA: 'Nvidia', AMZN: 'Amazon', GOOGL: 'Alphabet', META: 'Meta', TSLA: 'Tesla', AVGO: 'Broadcom',
    SHY: '1–3Y Treasury', IEI: '3–7Y Treasury', IEF: '7–10Y Treasury', TLH: '10–20Y Treasury', TLT: '20Y+ Treasury',
    UUP: 'US Dollar Index (long USD)', FXE: 'Euro', FXY: 'Japanese yen', FXB: 'British pound', FXC: 'Canadian dollar', FXF: 'Swiss franc',
    GLD: 'Gold', SLV: 'Silver', PPLT: 'Platinum', CPER: 'Copper', USO: 'WTI crude', BNO: 'Brent crude', UNG: 'Natural gas', UGA: 'Gasoline',
    DBA: 'Agriculture basket', CORN: 'Corn', WEAT: 'Wheat', DBC: 'Broad commodities',
  },
  defaults: { provider: 'snapshot', env: 'paper', feed: 'delayed_sip', intradayFeed: 'iex', refreshSec: 300, refreshMode: 'market', mode: 'auto' },
  github: { repo: 'JestersDevils/bbg-board', workflow: 'pages.yml', ref: 'main' },
  cryptoApi: 'https://api.coingecko.com/api/v3',
};
