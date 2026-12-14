# Cloudflare Worker setup (free): live quotes on the website

The website can't call iTick or Yahoo Finance directly from the browser: iTick needs your API key sent in a
request header (which must stay secret), and Yahoo blocks cross-site requests. A small, free Cloudflare Worker
sits in between and holds your key. You do this once; it takes about 10 minutes.

**What you get:** E-mini S&P, Nasdaq, Dow and Russell futures and WTI crude from iTick, refreshed every minute
(the iTick free plan allows 5 single quotes a minute); indices, VIX, the Dollar Index, FX, other commodities,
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
| `ITICK_CALLS` / `ITICK_REFRESH_SEC` | `5` / `60` | Calls per round / seconds between rounds. On a paid plan raise the calls or shorten the interval |

## 5. Test the Worker
1. On the worker's page, copy its address (shown under **Domains & Routes** or next to **Visit**). It looks like
   `https://bbg-live.<your-subdomain>.workers.dev`.
2. Open this in a browser tab, using your address:
   `https://bbg-live.<your-subdomain>.workers.dev/live?symbols=ES=F,NQ=F,%5EVIX`
3. You should see JSON with `"source":"iTick + Yahoo"`, and `"src":"iTick"` on ES=F and NQ=F.
   - `"errors":{"itick":"... Invalid API key ..."}`: the secret is wrong or missing; redo step 4.
   - `"... too much ..."`: the free plan's 5-a-minute limit was hit; wait a minute and reload.
   - No `iTick` at all: the `ITICK_API_KEY` secret isn't set on this worker.

## 6. Connect the dashboard
1. Open the dashboard: <https://jestersdevils.github.io/bbg-board/>.
2. Click **⚙ SETTINGS**.
3. In **Live streaming**, make sure **Stream live prices** is ticked.
4. Paste the worker address (without `/live`) into **Live quote proxy URL**.
5. Leave **Proxy poll every (seconds)** at 15, or blank. Click **SAVE**.
6. Click **FEEDS** in the header. **Quote relay** should say *working*, with *iTick + Yahoo via relay*. Prices that
   arrive from the relay flash as they change.

Do steps 2–5 on each device or browser you use; the setting is saved per browser.

## Notes
- **Free limits:** Cloudflare's free plan allows 100,000 requests a day; one open screen polling every 15 s uses
  about 5,800. The Worker calls iTick at most 5 times a minute however many screens are open.
- **The GitHub build also uses iTick** (3 calls per build, for the snapshot). If the Worker sometimes reports
  "too much", set a repository variable `ITICK_BUILD_SYMBOLS` to `none` (repo Settings → Secrets and variables →
  Actions → Variables) so only the Worker uses your iTick allowance.
- **Updating the code later:** repeat step 3; your secret and variables are kept.
- **Hosting the page somewhere else:** add that site's address to `ALLOW_ORIGINS` at the top of the Worker code.
- **Your key stays private:** it is stored as a Cloudflare secret and only sent from the Worker to iTick. It never
  appears in the page, the repository or the browser.
