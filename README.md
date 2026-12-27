# US Markets Monitor

A terminal-style HTML5 dashboard for US markets. It runs in any modern browser: Windows, Mac, Linux, iPhone/iPad, Android, Chromebook. It can also be installed as an app (PWA).

**Panels:** US equity indices · S&P sectors heatmap · mega-caps · open/close with **indicated open** (futures proxy) · intraday chart · Treasury curve move · Dollar Index & FX · major commodities. Auto-refreshes every 5 minutes by default (Settings → Refresh data every …).

## Data sources

| Source | What it supplies | Key needed? |
|---|---|---|
| **Free snapshot (default)**: Yahoo Finance via [yfinance](https://github.com/ranaroussi/yfinance), the [U.S. Treasury daily par yield curve](https://home.treasury.gov/resource-center/data-chart-center/interest-rates/TextView?type=daily_treasury_yield_curve), and the NYSE calendar via [pandas_market_calendars](https://github.com/rsheftel/pandas_market_calendars) | Cash indices (SPX, NDX, INDU, RTY, VIX), **index futures** (ES, NQ, YM, RTY, TY, US), **ICE Dollar Index (DXY)** and FX pairs, **commodity futures** (CL, CO, NG, RB, HO, GC, SI, HG, PL, corn, wheat, soybeans), **live Treasury yields** (3M, 2Y, 5Y, 10Y, 30Y), the **official 1M–30Y curve**, sectors and mega-caps | No |

**How the free snapshot works:** browsers can't call Yahoo directly because it blocks cross-site requests. Instead, the GitHub Action in `.github/workflows/pages.yml` runs `tools/fetch_data.py` a few times a day (late evening, early morning, pre-market, after the open and after the close, New York time). It publishes `data/market.json` together with the site, and the app reads that file. Between builds, the website streams crypto (and US stocks, if you enter a Finnhub key); the local LAN server also streams everything else and refreshes news, calendar actuals, Fed probabilities, the Treasury curve, economy, funding and credit data every few minutes. Yahoo data is unofficial and for personal use. GitHub pauses scheduled workflows in repos with no activity for 60 days, so push any commit to restart them.

**Indicated open:** last cash close × (futures now ÷ futures at that 4pm close). It pairs ES with the S&P 500, NQ with the Nasdaq 100, YM with the Dow and RTY with the Russell 2000. Once the market opens, the table shows the actual open vs the prior close.

## Calendar, news and US data
- **Economic calendar (past day + next 7 days):** the [Forex Factory](https://www.forexfactory.com/calendar) calendar for the current week, with impact, forecast and previous values. Days beyond that week come from the official [BLS release schedule](https://www.bls.gov/schedule/news_release/) and the [Fed FOMC calendar](https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm). Large-cap **earnings dates** come from Alpha Vantage, plus **NYSE holidays and early closes**. You can filter by region, impact, earnings and holidays.
- **Top news:** RSS from CNBC, Financial Times, New York Times, Wall Street Journal, MarketWatch, Yahoo Finance and the Federal Reserve. AP and Reuters come through Google News search, because neither offers public RSS. Headlines are merged, de-duplicated, sorted newest first and filterable by source, and link to the publisher (FT, WSJ and NYT may need a subscription). Alpha Vantage's news endpoint is premium-only, so it isn't used.
- **Funding conditions (Massive):** overnight rates (EFFR, IORB, SOFR, TGCR, OBFR, 90-day commercial paper) with 1-day, 1-week and 1-month changes, the 25th–75th percentile spread and volumes. Also the Fed's reverse repo and repo usage, the target range, SOFR − IORB, and the last FOMC move.
- **US economy · all series (Massive):** every series from Massive's `/fed/v1` endpoints. Inflation: CPI, core CPI, PCE and core PCE as YoY, MoM and level, plus consumer spending. Inflation expectations: the Cleveland Fed model and market breakevens. Labor market: unemployment, participation, job openings and wages. Treasury yields: 1M–30Y, plus 2s10s and 3m10y. Refreshed every 6 hours.
- **Corporate events (Massive `/tmx/v1/corporate-events`, Wall Street Horizon):** earnings dates (with Finnhub EPS estimates) plus dividends, splits, shareholder meetings and analyst days for the large caps, in the calendar. This endpoint needs a Massive plan that includes it. Until then, earnings come from Finnhub or Alpha Vantage, and FEEDS says so.
- **Latest US economic data:** from Massive: CPI and core CPI YoY, PCE and core PCE YoY, unemployment, average hourly earnings YoY, JOLTS job openings, the effective fed funds rate and the target range. From Alpha Vantage: payrolls change, retail sales MoM and real GDP. Alpha Vantage also covers CPI, unemployment and fed funds when there is no Massive key.

### Provider keys
The repository is public and its GitHub builds use **no secrets**: they fetch only sources that need no key. Feeds that need
a key run where the key is saved:
- **On the website:** open ⚙ SETTINGS → KEYS & LOGINS and save the Finnhub, Massive, Alpha Vantage and Eulerpool keys. They
  stay in that browser (localStorage, unencrypted) and each is sent only to its own provider, so use a device that is yours.
  Every other browser or device needs them typed in again. `js/webfeeds.js` runs the feeds and remembers when each is next due.
- **On the LAN server:** the same tab at http://localhost:8080/ or `set-keys.bat` (encrypted on the PC).

| Key | On the website | Only on the LAN server |
|---|---|---|
| Finnhub | live stock and FX stream, market news (10 min), earnings dates (6 h) | |
| Massive | funding conditions, US economy, indicators (6 h, 5 calls) | official futures settlements; the website compares with Yahoo's previous close |
| Alpha Vantage | payrolls, retail sales, GDP (daily, 3 calls) | |
| Eulerpool | credit windows (12 h, 3 calls) | |
| Narwhal | not possible: its API refuses calls from web pages | rate odds, world yields, auctions, positioning |
| Alpaca | never: paid key | real-time stock stream |

Free limits are shared by every place a key is used: Alpha Vantage allows 25 calls a day (each browser uses about 3, the LAN
server about 10) and Massive 5 a minute. A free Finnhub key allows one stream at a time.

## Run it

**Online:** https://jestersdevils.github.io/bbg-board/ works on any device. On Android, use Chrome ⋮ → *Install app*. On iPhone, use Safari Share → *Add to Home Screen*.

**On your PC:** double-click `start-windows.bat` (Windows) or run `./start-mac-linux.sh` (Mac/Linux). Both need Node.js or Python 3. Without a local data file, the app loads the snapshot from the online site. For fresher data, generate the file yourself with `pip install -r tools/requirements.txt` and then `python tools/fetch_data.py data/market.json`.

**Local LAN server (Windows, fastest):** `start-lan-server.bat` runs `server/local.mjs` (Node.js 22+) on your PC, for every device on your home network: live quotes refreshed every 10 s, Finnhub news every 2 min, RSS every 5 min, FedWatch every 10 min, the calendar every 15 min, the snapshot rebuilt with `tools/fetch_data.py` every 15 min, and one shared stock stream (Alpaca for US stocks when its keys are saved, Finnhub for FX and as the fallback). Save your keys once with `set-keys.bat`: they are encrypted to your Windows account in `%USERPROFILE%\.bbg-board\keys.xml`, outside the repository, and only the server process sees them. Close the server window to stop it. It answers only LAN addresses; a Windows Firewall rule for TCP 8080 on the Private profile, local subnet only, lets other devices in. Free-tier limits are kept (Massive every 6 h, Eulerpool every 12 h, Alpha Vantage daily, plus the Python build's own caches). GitHub Pages works independently. Details: `docs/local-server.md`.

**Phones and tablets on your Wi-Fi:** start the server with `--lan`, for example `start-windows.bat --lan`.

**Single file:** `dist/markets-monitor.html` also reads the online snapshot.

## Settings
| Setting | Notes |
|---|---|
| Auto-refresh | Market schedule (default), fixed interval, or off |
| Live streaming | On/off, poll interval |

The **KEYS & LOGINS** tab holds everything secret:

| Key | Where it is kept |
|---|---|
| Data provider keys on the LAN server (Finnhub, Massive, Alpha Vantage, Eulerpool, Narwhal, Alpaca, BLS email) | Encrypted on the PC that runs it. Editable only there, at http://localhost:8080/; never sent back to the page |
| Data provider keys on the website (Finnhub, Massive, Alpha Vantage, Eulerpool) | That browser's localStorage |
| GitHub token (optional: lets ⟳ REFRESH start a data build) | That browser's localStorage |

## Files
```
index.html            app page (multi-file version)
css/style.css         styles
js/config.js          data locations and defaults
js/settings.js        browser settings + local-server detection
js/app.js             rendering, settings, refresh
js/webfeeds.js        feeds that need a key, on the website
js/providers/snapshot.js   reads the free market.json snapshot
tools/fetch_data.py   builds market.json (Yahoo via yfinance, U.S. Treasury, NYSE calendar)
tools/events.py       calendar, earnings, US data, news (Forex Factory, Massive, Alpha Vantage, RSS)
tools/massive.py      Massive futures settlements + economic data
tools/narwhal.py      Narwhal: rate odds, world yields, auctions, positioning, and its monthly spending limit
tools/requirements.txt  Python packages for fetch_data.py
manifest.webmanifest  PWA manifest      sw.js  offline app shell
.github/workflows/pages.yml     builds data + deploys Pages (every 10 min)
.github/workflows/diagnose.yml  manual live-site check
icons/                app icons
server/local.mjs      LAN server (Node 22+)     server/feeds.mjs  its quotes and data jobs
server/server.js      simple local server + live quote relay (Node, no dependencies)
server/server.py      same in Python
start-windows.bat     launcher (Windows)      start-mac-linux.sh  launcher (Mac/Linux)
start-lan-server.bat  LAN server with keys    set-keys.bat        save keys (encrypted, once)
tools/build.js        rebuilds dist/markets-monitor.html (node tools/build.js)
dist/markets-monitor.html   everything in one file
```

### Fed funds futures · FOMC probabilities
Implied policy-rate path and cut/hold/hike probabilities for the next 8 FOMC meetings, computed CME FedWatch-style
from CBOT 30-day fed funds futures (Yahoo `ZQ<month><yy>.CBT`), the effective fed funds rate and target range
(New York Fed API, no key) and the Fed's meeting calendar. An approximation, not CME's own data.

### Actual vs forecast
Released economic data show the actual next to the forecast with ▲ above / ▼ below / = in line. Actuals come from
the official series via Massive and Alpha Vantage (CPI y/y, nonfarm payrolls, unemployment rate, GDP), refetched about
an hour after each of those releases.

### Expected cash open
The Futures table shows each index future's cash index, last cash close, expected (indicated) cash open and gap.

### Index futures · VIX · fair value
ES/NQ/YM/RTY with their cash index, premium (futures − cash), fair value = cash × (T-bill rate − dividend yield) ×
days to expiry / 360, and premium minus fair value. With the cash market closed it shows the fair-value-implied open
(futures ÷ (1 + carry)) and gap. Below: VIX, VIX9D, VIX3M, VVIX and the VIX/VIX3M term-structure ratio.

### Arranging windows
Drag a window by ⠿ on its title bar (mouse or touch; arrow keys on a focused ⠿ also move it), ⇔ toggles full width,
✕ closes it. ▦ WINDOWS reopens closed windows, reorders them, adds watchlist windows (any instruments in the feed)
and resets the layout. Every change is saved automatically in this browser ("Layout saved ✓"). COPY LAYOUT LINK
gives a link that applies the same layout on another device or browser; LOAD LAYOUT accepts a pasted link or code.

### Refresh & schedule
* **⟳ REFRESH** always loads the newest copy of the data (bypassing browser and CDN caches, never going back to an
  older copy) plus live crypto prices. To make it start a brand-new data pull as well, add a GitHub token in
  ⚙ SETTINGS → KEYS & LOGINS: a fine-grained token for this repository only with **Actions: Read and write**. It is stored only in
  that browser and sent only to api.github.com. The app shows a timer and loads the new snapshot when it's ready
  (about 2–4 min). On the bundled local server, REFRESH runs `tools/fetch_data.py` on your computer instead
  (needs `pip install -r tools/requirements.txt`).
* **Auto-refresh** (default): every 5 min from Sunday 5pm to Friday 5pm New York time, every 30 min otherwise.
  The GitHub Action asks to rebuild on the same schedule (`tools/gate.py`), **but GitHub throttles frequent
  scheduled runs and often starts them only every 1–2 hours.** The header flags stale data with ⟳ PULL NOW.
  With a GitHub token in Settings, any open copy of the app starts a build itself whenever the data is older than
  the schedule (7 min on weekdays, 33 min otherwise), so a display board stays current. For updates with no
  browser open, use a free external scheduler (e.g. cron-job.org) to POST every 5 min to
  `https://api.github.com/repos/JestersDevils/bbg-board/actions/workflows/pages.yml/dispatches` with body
  `{"ref":"main"}` and headers `Authorization: Bearer <token>` and `Accept: application/vnd.github+json`.
  If a build can't fetch data, the previous snapshot is kept; a failed Pages deploy is retried once.

### Crypto
Top coins by market cap (stablecoins and wrapped tokens excluded): price, 1h/24h/7d change, 24h range, market cap,
volume and a 7-day sparkline, plus total market cap and BTC/ETH dominance. Live from the CoinGecko public API in
your browser; BTC, ETH and other majors are also in the snapshot (Yahoo) as a fallback and for watchlists.

### Live streaming (prices update as they arrive)
The page loads once; prices then stream into it and changed cells flash green/red. Indicated opens and fair values
are recalculated from each new futures price. The header shows each live source: green = streaming.

| Data | Live source | Needs |
|---|---|---|
| Crypto | Coinbase Exchange WebSocket, tick-by-tick (+ CoinGecko for rankings/market caps) | nothing |
| US stocks & ETFs (mega-caps, sectors), FX | Finnhub WebSocket (Alpaca on the LAN server), or the quote relay below when no stock feed is set | Website: a free Finnhub key in Settings. LAN server: its saved keys |
| Index futures, cash indices, VIX, DXY, commodities, Treasury yields | Yahoo Finance chart API through the local server, polled every 10–15 s | a local server; the website shows the last snapshot build |
| News, calendar actuals, Fed probabilities, Treasury curve, indicators, funding/economy, credit | the LAN server's data jobs (every 2 min to 24 h) | the LAN server; the website shows the last snapshot build |

Yahoo's CME futures prices are typically ~10 min delayed; cash indices and FX are close to real time. Browsers
can't read Yahoo directly (no CORS), which is why futures and indices are live only on a local server.

### Narwhal (LAN server only)
narwhalapi.com, free plan with $10 of credit a month. Save the key on the PC in ⚙ SETTINGS → KEYS & LOGINS or with
`set-keys.bat`; the GitHub builds don't use it. It feeds four windows: central bank rate odds (every 2 hours), world
government yields with US inflation expectations, Treasury auctions (both about twice a day), and CFTC futures positioning
(weekly). It has no stock index futures, so ES and NQ still come from Yahoo. `tools/narwhal.py` keeps the spending down:
- A running total stops at $9.00 a month, and no call is made when Narwhal reports less than $0.50 left.
- When a limit is reached, the windows keep their last data until the credit renews on the 1st. FEEDS shows the total.

### Massive and Eulerpool
- **MASSIVE_API_KEY** (massive.com, formerly Polygon.io; the free Basic plan is enough): official CME **settlement prices**
  for ES, NQ, YM and RTY, used as the previous close for the day's change (the FEEDS dialog shows the contract and session).
  It also supplies the economic data listed above. The plan allows 5 calls a minute, so the build spaces its calls 12.5 s apart.
  It caches settlements for 3 hours and economic data for a day, or until a covered release comes out.
- **EULERPOOL_API_KEY** (eulerpool.com, sent only to `api.eulerpool.com`). It feeds the credit windows, three calls refreshed every 12 hours:
  - **Sovereign Credit:** G10 default spreads, ratings and country risk premiums from `/api/1/macro/country-risk`, which uses the Damodaran method and updates weekly.
  - **Corporate Credit:** corporate credit spread indices from `/api/1/macro/credit-spreads` (ICE BofA OAS and Moody's Baa/Aaa, via FRED), plus implied default probabilities by credit bucket from `/api/1/fixed-income/default-probabilities`.

  The build keeps its own history, for 1W/1M changes and trend lines.
