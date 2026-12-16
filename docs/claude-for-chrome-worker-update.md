# Task for Claude in Chrome: update the bbg-live Cloudflare Worker

Paste this whole file into Claude in Chrome (or attach it) and say: **"Do this task."**
Use it any time the Worker code in GitHub changes.

You are helping me deploy the latest code of my Cloudflare Worker `bbg-live`. It serves live quotes, the dashboard's
data (`/data`) and a Finnhub stock stream (`/stream`) for my dashboard at https://jestersdevils.github.io/bbg-board/.
I am already signed in to Cloudflare in this browser. Work through the parts in order, tell me what you did after
each part, and give me a short report at the end.

## Ground rules
- Only touch the Worker named `bbg-live` and its settings. Do not delete, rename or change anything else in my
  Cloudflare account, and do not change plans, billing, domains or DNS. If a page asks for payment or an upgrade, stop and ask me.
- **Never type, paste, reveal, read out, copy or change any API key or secret value.** I type every secret value myself.
  When a step needs one, click into the empty **Value** field, then stop and tell me:
  "Please type the value for `<NAME>` now, then tell me when it's done." Wait for my reply before going on.
- Never open or show the value of an existing secret. Only check that its **name** is listed.
- **Alpaca is not part of this setup.** Do not add, look for, open or mention any Alpaca key or setting.
- Cloudflare renames buttons often. If a screen doesn't match, use the closest equivalent; if you can't find it, stop and describe what you see.
- Before clicking **Deploy** or **Save**, tell me what you are about to save.

## Part 1: Deploy the new code
1. Open https://raw.githubusercontent.com/JestersDevils/bbg-board/main/worker/live-proxy.js in a new tab.
   Select all of the text and copy it. Check that it contains the line `async function finnhubStream(`.
2. Go to https://dash.cloudflare.com/ → **Workers & Pages** (left sidebar, possibly under **Compute**) →
   open **bbg-live** → **Edit code**.
3. In the editor, click into the code, select all, and paste the copied code over it. Make sure the old code is
   fully replaced: the file should start with the same comment lines as the GitHub page.
4. Tell me you're about to deploy, then click **Deploy**. Report any error the editor shows.

## Part 2: Check the Worker's settings (names only)
1. In **bbg-live → Settings → Variables and Secrets**, list the names that are there without opening any value.
2. These secrets should be listed: `ITICK_API_KEY`, `FINNHUB_API_KEY`, `MASSIVE_API_KEY`, `ALPHAVANTAGE_API_KEY`,
   `EULERPOOL_API_KEY`. For any that is missing: **Add** → **Type: Secret** → exact name → click into **Value** →
   stop and ask me to type it → when I say it's done → **Deploy** / **Save**.
   `FINNHUB_API_KEY` matters most: the dashboard's stock stream now goes through the Worker with this key.
3. If there are plain-text variables named `ITICK_SYMBOLS`, `ITICK_CALLS` or `ITICK_HOST`, tell me their values
   (they are not secret). Don't change them.
4. In **Settings → Bindings**, check there is a KV namespace bound with the variable name `ITICK_KV`.
5. In **Settings → Trigger Events** (or **Triggers**), check there is a cron trigger `*/2 * * * *`.
   Report anything missing; don't add bindings or triggers unless I say so.

## Part 3: Test
1. Open https://bbg-live.123glenlivett.workers.dev/live?symbols=ES=F,CL=F,AAPL and report the `source` field and
   whether each symbol has a `last` price.
2. Open https://bbg-live.123glenlivett.workers.dev/data and report the `generated_at` time and any feed that shows an error.
   Do not copy anything that looks like a key (there shouldn't be any).
3. Open https://jestersdevils.github.io/bbg-board/ , reload it, and click **FEEDS** in the header. Report what these lines say:
   - **Stock stream (Finnhub)**: should say *Finnhub via Worker* (outside US market hours it may only say *waiting for trades*).
   - **Quote relay**: should say *working*, with *iTick + Yahoo*.
   - **Cloudflare Worker (data refresh)**: the `/data` line and any red rows.
   Nothing needs to be entered in the dashboard's Settings: the Worker is built in.

## Report
End with a short list: deployed yes/no, missing secret names (if any), variables found, KV and cron status,
and the three test results.
