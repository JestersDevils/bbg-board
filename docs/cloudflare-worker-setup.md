# Cloudflare Worker setup (free): live quotes on the website

The website can't call iTick or Yahoo Finance directly from the browser: iTick needs your API key sent in a
request header (which must stay secret), and Yahoo blocks cross-site requests. A small, free Cloudflare Worker
sits in between and holds your key. You do this once; it takes about 10 minutes.

**What you get:** E-mini S&P, Nasdaq, Dow and Russell futures and WTI crude from iTick, refreshed every 2 minutes
(the iTick free plan allows single quotes only, 5 a minute); indices, VIX, the Dollar Index, FX, other commodities,
yields and stocks from Yahoo, refreshed every 15 seconds. Crypto keeps streaming from Coinbase.

## 1. Create a free Cloudflare account
1. Go to <https://dash.cloudflare.com/sign-up>.
2. Enter your email and a password, then click **Sign up**.
3. Open the verification email from Cloudflare and click the link.
4. If Cloudflare asks what you want to do first, skip it. You do **not** need a domain or a credit card; the
   Workers free plan is enough.

## 2. Create the Worker
1. In the Cloudflare dashboard, open **Workers & Pages** in the left sidebar (it may sit under **Compute**).
2. Click **Create** (or **Create application**), then **Create Worker**. If you are offered templates, pick
   **Start with Hello World!**
3. Name it `bbg-live` (any name works; it becomes part of the address).
4. Click **Deploy**. Cloudflare creates a sample worker at `https://bbg-live.<your-subdomain>.workers.dev`.
   - The first time, Cloudflare may ask you to choose your `workers.dev` subdomain. Pick anything, such as your
     initials, and confirm.

## 3. Paste in the relay code
1. On the new worker's page, click **Edit code** (top right). An editor opens with a file named `worker.js`.
2. Select everything in the editor (Ctrl+A / Cmd+A) and delete it.
3. Open the relay code from this repository:
   <https://raw.githubusercontent.com/JestersDevils/bbg-board/main/worker/live-proxy.js>
   Select all of it, copy it, and paste it into the empty editor.
4. Click **Deploy** (top right), then confirm. Go back to the worker with the arrow or breadcrumb at top left.

## 4. Add your iTick key as a secret
1. On the worker's page, open the **Settings** tab.
2. Find **Variables and Secrets** and click **Add**.
3. Set **Type** to **Secret**, **Variable name** to `ITICK_API_KEY`, and paste your iTick API key into **Value**.
   Use **Secret**, not Text, so the key is hidden after you save it.
4. Click **Deploy** (or **Save and deploy**).

Optional plain-text variables, added the same way with **Type: Text**:

| Name | Default | What it does |
|---|---|---|
| `ITICK_SYMBOLS` | `ES=F,NQ=F,YM=F,RTY=F,CL=F` | Which symbols iTick refreshes. More than 5 are refreshed in rotation, 5 a minute (oldest first). Others available: `GC=F,NG=F,HG=F,SI=F,ZN=F,ZB=F,RB=F,HO=F,PL=F,ZC=F,ZW=F,ZS=F,EURUSD=X,JPY=X,GBPUSD=X,CAD=X,CHF=X,AUDUSD=X,AAPL,MSFT,NVDA,AMZN,GOOGL,META,AVGO,TSLA` |
| `ITICK_HOST` | `https://api-free.itick.org` | Use `https://api.itick.org` if you upgrade to a paid plan |
| `ITICK_CALLS` / `ITICK_GAP_MS` | `5` / `2500` | iTick calls per scheduled run / pause between them. On a paid plan raise the calls (and run the cron every minute) |

## 4b. Let the Worker refresh iTick on a schedule (needed for iTick)
Cloudflare runs several copies of a Worker at once, so iTick is called from one scheduled run every 2 minutes and
the result is kept in Workers KV (Cloudflare's free key-value store), which every request reads.

**Create the KV store**
1. In the left sidebar, open **Storage & Databases** → **KV** (on some accounts: **Workers & Pages** → **KV**).
2. Click **Create** (or **Create a namespace**), name it `bbg-itick`, and click **Add** / **Create**.

**Connect it to the Worker**
1. Open your `bbg-live` Worker → **Settings** → **Bindings** → **Add** (or **Add binding**).
2. Choose **KV namespace**.
3. **Variable name**: `ITICK_KV` (exactly). **KV namespace**: `bbg-itick`.
4. Click **Add binding** / **Deploy**.

**Add the schedule**
1. Still in the Worker's **Settings**, find **Trigger Events** (or **Triggers** → **Cron Triggers**) and click
   **Add** → **Cron Triggers**.
2. Choose a custom schedule and enter `*/2 * * * *` (every 2 minutes). Click **Add** / **Deploy**.

Every 2 minutes is 720 KV writes a day, under the free plan's 1,000. The first scheduled run happens within 2
minutes; until then the Worker serves Yahoo prices and reports "no scheduled run yet".

## 5. Test the Worker
1. On the worker's page, copy its address (shown under **Domains & Routes** or next to **Visit**). It looks like
   `https://bbg-live.<your-subdomain>.workers.dev`.
2. Open this in a browser tab, using your address:
   `https://bbg-live.<your-subdomain>.workers.dev/live?symbols=ES=F,NQ=F,%5EVIX`
3. You should see JSON with `"source":"iTick + Yahoo"`, `"itick_mode":"scheduled + KV"`, and (once the first
   scheduled run has happened, within 2 minutes) `"src":"iTick"` on ES=F and NQ=F.
   - `"errors":{"itick":"... Invalid API key ..."}`: the secret is wrong or missing; redo step 4.
   - `"... 429 ..."` or `"... too much ..."`: iTick's rate limit was hit; the next scheduled run retries.
   - `"no scheduled run yet"` after more than 2 minutes: check the cron trigger and the `ITICK_KV` binding (step 4b).
   - No `iTick` at all: the `ITICK_API_KEY` secret isn't set on this worker.

## 6. Connect the dashboard
Nothing to do: the Worker address is built into the app (`dataWorker` in `js/config.js`), so every browser and device
uses it for live quotes, the Finnhub stock stream and `/data` with no Settings changes. If you rename or move the
Worker, change that one line.

To deploy new Worker code later, run [claude-for-chrome-worker-update.md](claude-for-chrome-worker-update.md) in Claude in Chrome.

- **Finnhub stream:** the dashboard connects to `wss://<worker>/stream`; the Worker opens Finnhub's stream with its
  `FINNHUB_API_KEY` secret and passes trades back, so the key never reaches a browser. A Finnhub key typed in Settings
  still overrides this.
- Click **FEEDS** in the header. **Stock stream** should say *Finnhub via Worker* and **Quote relay** *iTick + Yahoo via relay*.

## Notes
- **Free limits:** Cloudflare's free plan allows 100,000 requests a day; one open screen polling every 15 s uses
  about 5,800. The Worker calls iTick at most 5 times a minute however many screens are open.
- **The GitHub build leaves iTick to the Worker** by default. To have the build use it too, set a repository
  variable `ITICK_BUILD_SYMBOLS` (e.g. `ES=F,NQ=F,CL=F`) under repo Settings → Secrets and variables → Actions →
  Variables; the two then share the 5-calls-a-minute allowance.
- **Updating the code later:** repeat step 3; your secret, variables, KV binding and schedule are kept.
- **Hosting the page somewhere else:** add that site's address to `ALLOW_ORIGINS` at the top of the Worker code.
- **Your key stays private:** it is stored as a Cloudflare secret and only sent from the Worker to iTick. It never
  appears in the page, the repository or the browser.

## 7. Data refresh on Cloudflare

The same Worker also refreshes the dashboard's slower data, so the site no longer depends on a GitHub build every
few minutes. Its cron run (every 2 minutes) does one data job per run, most overdue first, and saves everything
in the `ITICK_KV` namespace with a single write per run (720 a day; the free limit is 1,000). The dashboard reads
it from `GET /data` and uses each section when it is newer than the GitHub snapshot.

| Section | Source | Refreshed | Needs secret |
|---|---|---|---|
| News | Finnhub market news + publisher RSS (CNBC, FT, NYT, WSJ, MarketWatch, AP, Reuters, Yahoo, Fed) | every 10 min | `FINNHUB_API_KEY` (RSS needs none) |
| Calendar actuals | Forex Factory this-week calendar | hourly | none |
| Fed probabilities | Fed funds futures (Yahoo) + NY Fed EFFR + Fed FOMC calendar | hourly | none |
| Treasury curve | U.S. Treasury daily par yield curve | every 2 h | none |
| Funding conditions, US economy, indicators | Massive `/fed/v1` (5 calls) | every 6 h | `MASSIVE_API_KEY` |
| Payrolls, retail sales, GDP | Alpha Vantage (3 calls) | daily | `ALPHAVANTAGE_API_KEY` |
| Sovereign and corporate credit | Eulerpool (3 calls) | every 12 h | `EULERPOOL_API_KEY` |

Setup: add the four secrets (Settings → Variables and Secrets → Add → Type **Secret**), paste the latest
`worker/live-proxy.js`, keep the `ITICK_KV` binding and the `*/2 * * * *` cron. A section whose secret is missing is
skipped, and the GitHub snapshot's copy is used instead. The step-by-step task for Claude in Chrome is in
[claude-for-chrome-cloudflare-data.md](claude-for-chrome-cloudflare-data.md).

Check it: open `https://<your-worker>.workers.dev/data`. All sections appear within about 20 minutes, and `feeds`
lists each job's status. The dashboard's FEEDS dialog shows the same rows under **Cloudflare Worker (data
refresh)**. The GitHub repository secrets stay as they are: the build still runs a few times a day for the
NYSE calendar, FOMC and BLS schedules, earnings, futures settlements, openings and fair value, and as the fallback.
The workflow `.github/workflows/worker-check.yml` runs every data job once against the real sources whenever
the Worker code changes. It prints a summary, never a key.
