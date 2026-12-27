# Local LAN server

`server/local.mjs` runs the dashboard on your Windows PC for every device on your home network, faster than the
hosted site. It imports the Cloudflare Worker's own code (`worker/live-proxy.js`), so both stay in step, and adds a
shared stock stream and a local snapshot build. GitHub Pages and the `bbg-live` Worker keep working as before.

## One-time setup

1. Node.js 22 or newer (`winget install OpenJS.NodeJS.LTS`) and the Python build's packages
   (`python -m pip install --user -r tools/requirements.txt`).
2. Double-click `set-keys.bat` and type each key when asked (input is hidden; Enter keeps what is saved or skips it).
   Keys are stored with Windows DPAPI, encrypted to your Windows account, in `%USERPROFILE%\.bbg-board\keys.xml`,
   outside the repository. Run it again any time to change one key, or use ⚙ SETTINGS → KEYS & LOGINS at
   http://localhost:8080/ on this PC: it updates the same file and the running server uses the new key right away.
   Other devices only see which keys are saved. (On the PC itself, the LAN address counts as another device.)
3. Windows Firewall: one inbound rule, "bbg-board LAN server (TCP 8080)": TCP 8080, Private profile, remote
   addresses LocalSubnet, program `node.exe`. The server itself also refuses any address that is not loopback,
   private (10/8, 172.16/12, 192.168/16), link-local or IPv6 unique-local.

## Use

Double-click `start-lan-server.bat`. It opens http://localhost:8080/ and prints the LAN address for other devices
(for example http://192.168.0.101:8080/). Close the window to stop the server. Nothing starts with Windows.

The app sees `proxy/health` and switches to the local server for `/data`, the quote relay and the stock stream.
FEEDS shows the jobs under "Local server (data refresh)". `http://<pc>:8080/proxy/health` shows which keys are
loaded (yes/no only), the stream state and the last snapshot build.

| Job | Hosted (Worker / GitHub) | Local |
| --- | --- | --- |
| Quote relay (Yahoo + iTick) | every 15 s per browser | every 10 s, 4 s shared cache |
| Finnhub news / RSS | 10 min | 2 min / 5 min (Google News throttles) |
| Forex Factory, FedWatch | 60 min | 15 min (Forex Factory throttles), 10 min |
| Treasury curve | 2 h | 30 min |
| Massive, Alpha Vantage, Eulerpool | 6 h, 24 h, 12 h | same (free-tier limits) |
| Snapshot (`tools/fetch_data.py`) | a few GitHub builds a day | every 15 min |
| CoinGecko crypto table | each browser | one shared call, cached 2 min |
| Stock stream | Finnhub, one connection per browser | one shared connection: Alpaca (SIP, IEX if the plan has no SIP) for US stocks, Finnhub for FX |

Limits kept: iTick runs 1 call a minute here, so with the Worker's 5 every 2 minutes the shared key stays under 5 a
minute. Massive's 5 calls a minute, Alpha Vantage's 25 a day and Eulerpool keep the Worker's intervals, and the
Python build caches those sources on disk (`.cache/`). If Alpaca refuses the stream because another app is using the
account's connection (code 406), the server leaves it alone, uses Finnhub for stocks and tries again in 30 minutes.
The stream connections close a minute after the last device disconnects, so the hosted site can use the Finnhub key.

Overrides (environment variables, set before starting): `PORT`, `ITICK_CALLS`, `EVERY_FH`, `EVERY_RSS0`,
`EVERY_RSS1`, `EVERY_FF`, `EVERY_FEDWATCH`, `EVERY_TREASURY` (minutes), `PULL_MARKET_MIN`, `PULL_OFF_MIN`,
`ALPACA_FEED` (`sip` or `iex`), `PYTHON`.
