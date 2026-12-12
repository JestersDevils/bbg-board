# US Markets Monitor

A terminal-style HTML5 dashboard for US markets. It runs in any modern browser: Windows, Mac, Linux, iPhone/iPad, Android, Chromebook. It can also be installed as an app (PWA).

**Panels:** US equity indices · S&P sectors heatmap · mega-caps · open/close with **indicated open** (futures proxy) · intraday chart · Treasury curve move · Dollar Index & FX · major commodities. Auto-refreshes every 60 seconds (adjustable).

## 1. Get Alpaca API keys (free)
1. Sign up at https://alpaca.markets. A paper-trading account is enough.
2. In the dashboard, open **API Keys** and generate a key ID and secret.
3. The app only reads market data. It never places orders.

## 2. Run it. Pick one way:

### A. Easiest: open the single file
Double-click `dist/markets-monitor.html`, then click **⚙ SETTINGS** and paste your keys.
If the panels show a *Network/CORS error*, your browser is blocking direct calls to Alpaca. Use option B.

### B. Local server (most reliable; also serves phones and tablets on your Wi-Fi)
Needs **Node.js** (https://nodejs.org) or **Python 3** (https://python.org). No packages to install.

- **Windows:** double-click `start-windows.bat`
- **Mac/Linux:** run `./start-mac-linux.sh`
- Or run `node server/server.js` or `python server/server.py` yourself

Then browse to http://localhost:8080.

**Use it on your phone or tablet:** start the server with `--lan`, for example `start-windows.bat --lan` or `node server/server.js --lan`. Then open the address it prints (such as `http://192.168.1.20:8080`) on any device on the same Wi-Fi.
Optional: set the environment variables `ALPACA_KEY_ID` and `ALPACA_SECRET_KEY` before starting. The server then supplies the keys and other devices don't need them. **Only do that on a network you trust.**

### C. Host it (GitHub Pages or any static host)
Push this folder to a GitHub repo, then enable **Settings → Pages → Deploy from branch**. Open the Pages URL on any device and enter keys in Settings. This works if your browser allows direct calls to Alpaca (see A). The `server/` folder isn't used there.

### Install as an app
When the app is served over http(s), as in B or C:
- **Chrome/Edge:** use the install icon in the address bar.
- **iPhone/iPad Safari:** Share → *Add to Home Screen*.
- **Android Chrome:** ⋮ → *Install app*.

## Settings
| Setting | Notes |
|---|---|
| Quote feed | *Consolidated, 15-min delayed* (free, default) · *IEX real-time* (free, IEX volume only) · *SIP real-time* (paid Alpaca data plan) |
| Intraday chart feed | IEX (free) or SIP (paid) |
| Account | Paper or Live: only the market clock uses this |
| Connection | Auto uses the local server when the app is served by it |

Keys are saved only in that browser's localStorage. **CLEAR KEYS** removes them.

## How the numbers are derived
Alpaca's stock data has no futures, index levels, ICE Dollar Index or Treasury yields, so the app uses clearly labeled ETF proxies:
- **Futures / indicated open:** SPY, QQQ, DIA, IWM trading after the 4pm close (after-hours, the 24-hour overnight venue, or pre-market). Indicated open = latest such trade; gap = vs the 4pm close. Once the market opens, the table shows the actual open vs the prior close.
- **Treasury curve:** SHY, IEI, IEF, TLH, TLT. Implied Δyield (bp) ≈ −price % ÷ duration × 100. The durations are approximations in `js/config.js`, and the short end is noisy.
- **Dollar Index:** UUP. **FX:** FXE, FXY, FXB, FXC, FXF.
- **Commodities:** GLD, SLV, PPLT, CPER, USO, BNO, UNG, UGA, CORN, WEAT, DBA, DBC.

Edit symbols, names and durations in `js/config.js`.

## Files
```
index.html            app page (multi-file version)
css/style.css         styles
js/config.js          symbols, names, durations, defaults
js/api.js             Alpaca REST calls (direct or via local server)
js/calc.js            derived numbers (changes, indicated open, curve, intraday)
js/app.js             rendering, settings, refresh
manifest.webmanifest  PWA manifest      sw.js  offline app shell
icons/                app icons
server/server.js      local server + Alpaca forwarder (Node, no dependencies)
server/server.py      same in Python
start-windows.bat     launcher (Windows)      start-mac-linux.sh  launcher (Mac/Linux)
tools/build.js        rebuilds dist/markets-monitor.html (node tools/build.js)
dist/markets-monitor.html   everything in one file
```
