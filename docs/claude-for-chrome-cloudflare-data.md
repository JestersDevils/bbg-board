# Task for Claude in Chrome: move the BBG Board data refresh to Cloudflare

Paste this whole file into Claude in Chrome (or attach it) and say: **"Do this task."**

You are helping me upgrade my Cloudflare Worker `bbg-live`. It already relays live quotes to my dashboard at
https://jestersdevils.github.io/bbg-board/. The new version also refreshes the dashboard's news, calendar
results, Fed probabilities, Treasury curve, Massive economy and funding data, economic indicators and Eulerpool
credit data on a schedule, and serves them at `/data`. I am already signed in to Cloudflare in this browser.
Work through the parts in order. Tell me what you did after each part, and give me a short report at the end.

## Ground rules
- Only touch the Worker named `bbg-live`, the KV namespace `bbg-itick` and the dashboard's Settings dialog.
- Do not delete, rename or reconfigure anything else in my Cloudflare account. Do not change plans, billing,
  domains, DNS or account settings. Do not accept anything that costs money: everything here runs on the free
  plan. If a page asks for payment or a plan upgrade, stop and ask me.
- **Never type, paste, reveal, read out, copy or change any API key or secret value.** I type every secret value
  myself. When a step needs a value, click into the empty **Value** field, then stop and tell me:
  "Please type the value for `<NAME>` now, then tell me when it's done." Wait for my reply before you go on.
- Never open, show or edit the value of an existing secret. Only check that its **name** is listed.
- **Alpaca is not part of this setup.** Do not add, look for, open or mention any Alpaca key or Alpaca setting,
  anywhere. If you see anything named Alpaca, leave it alone and don't report its contents.
- If the Cloudflare screens don't match these steps (Cloudflare renames buttons often), look for the closest
  equivalent. If you can't find it, stop and describe what you see.
- Before clicking **Deploy** or **Save** anywhere, tell me what you are about to save.

## Part 1: Add the API keys as Worker secrets (I type the values)
1. Go to https://dash.cloudflare.com/ → **Workers & Pages** (left sidebar, possibly under **Compute**) → open the
   Worker **bbg-live** → **Settings** tab → **Variables and Secrets**.
2. List the names already there, without opening any of them. `ITICK_API_KEY` should already be there; leave it alone.
3. For each name below that is **not** already listed, add it as a secret:
   **Add** → **Type: Secret** → **Variable name**: the exact name → click into **Value** → stop and ask me to type
   it → when I say it's done → **Deploy** / **Save**.

   | Variable name (exact) | What it is | Where I find the value |
   |---|---|---|
   | `FINNHUB_API_KEY` | Finnhub market news (free plan) | finnhub.io → Dashboard → API key |
   | `MASSIVE_API_KEY` | Massive (formerly Polygon.io) economy and funding data (free Basic plan) | massive.com → Dashboard → API Keys |
   | `ALPHAVANTAGE_API_KEY` | Alpha Vantage payrolls, retail sales and GDP (free key) | the key Alpha Vantage gave me when I signed up |
   | `EULERPOOL_API_KEY` | Eulerpool sovereign spreads, credit spreads and default probabilities | eulerpool.com → account → API |

   All four are optional: if I say I don't have one, skip it. The Worker then skips that section and the
   dashboard keeps using the GitHub build's copy.
4. Don't add any secret that isn't in this table, and don't add anything as a plain-text variable.

## Part 2: Replace the Worker code
1. Open a new tab: https://raw.githubusercontent.com/JestersDevils/bbg-board/main/worker/live-proxy.js
2. Check that it is JavaScript that starts with `// Cloudflare Worker (free plan) for the hosted dashboard` and
   contains `async scheduled(event, env, ctx)` and `/data`. Select all the text on the page and copy it.
3. Back on the `bbg-live` Worker page, click **Edit code** (top right). Click inside the code, select all
   (Ctrl+A or Cmd+A), delete it and paste the copied code.
4. Check the editor now starts with `// Cloudflare Worker (free plan) for the hosted dashboard` and ends with `};`.
   Click **Deploy** and confirm. Go back to the Worker's page.

## Part 3: Check the KV binding and the schedule (don't change what is already right)
On the `bbg-live` Worker page → **Settings**:
1. **Bindings:** there must be a **KV namespace** binding with variable name exactly `ITICK_KV`, pointing to
   `bbg-itick`. (The new code keeps all its data there.) If it is missing: **Add** → **KV namespace** → variable
   name `ITICK_KV`, namespace `bbg-itick` → **Add binding** / **Deploy**. If the namespace doesn't exist, create it
   first: left sidebar → **Storage & Databases** → **KV** → **Create** → name `bbg-itick`.
2. **Trigger Events** (or **Triggers** → **Cron Triggers**): there must be exactly one cron trigger,
   `*/2 * * * *` (every 2 minutes). If it is missing, add it. Don't add a second one, and don't make it more
   frequent: the free plan allows 1,000 KV writes a day and each run makes one.

## Part 4: Test
The Worker does one data job per run (every 2 minutes), so it takes about 20 minutes to fill every section.
1. Wait 5 minutes, then open https://bbg-live.123glenlivett.workers.dev/data
2. Report:
   - whether the reply has `"source":"Cloudflare Worker"` and a `"sections"` object, and which section names it
     has so far (`news`, `ff`, `fedwatch`, `treasury`, `massive_economy`, `indicators`, `cds`);
   - each entry in `"feeds"`: its `name`, `ok` (true, false or null) and `detail`.
3. Wait until 20 minutes have passed since Part 2, reload once and report the same again.
   - `ok: null` with "Worker secret … not set" means that key wasn't added in Part 1. That's fine if I skipped it.
   - `ok: false` means that job failed; copy its `detail` text into your report. It retries on its own.
   - If any `detail` contains something that looks like an API key (a long random string), stop and tell me
     straight away, without repeating it.
4. Also open https://bbg-live.123glenlivett.workers.dev/live?symbols=ES=F,%5EVIX and report `"itick_mode"`,
   `"source"` and `"errors"`. The live quotes should still work as before.

## Part 5: Check the dashboard
1. Open https://jestersdevils.github.io/bbg-board/ and reload it once (the site updates itself).
2. Click **⚙ SETTINGS**. Check **Live quote proxy URL** is `https://bbg-live.123glenlivett.workers.dev`. If it is
   empty or different, set it to exactly that, then click **SAVE**. Don't change any other field.
3. Click **FEEDS** in the header. Find the group **Cloudflare Worker (data refresh)** and report each row's status
   and detail. **Worker /data endpoint** should say *working*.
4. Close the dialog. Report the first 3 headlines in the **News** window and the time shown next to them.

## Final report
Tell me, briefly:
- Which secret names you found already, and which ones I added (names only, never values).
- Whether the new code was deployed, and what you found or changed for the KV binding and the cron trigger.
- The `/data` sections and feed results from Part 4, including any errors.
- The FEEDS results and headlines from Part 5.

Note: my GitHub repository secrets stay as they are. The GitHub build still runs a few times a day as the fallback
and for the market calendar, earnings and futures settlements.
