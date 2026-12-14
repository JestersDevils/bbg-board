# Task for Claude in Chrome: finish the BBG Board live-quote Worker on Cloudflare

Paste this whole file into Claude in Chrome (or attach it) and say: **"Do this task."**

You are helping me finish setting up my Cloudflare Worker `bbg-live`, which relays live market quotes (iTick and
Yahoo Finance) to my dashboard at https://jestersdevils.github.io/bbg-board/. I am already signed in to Cloudflare
in this browser. Work through the parts below in order, tell me what you did after each part, and give me a short
report at the end.

## Ground rules
- Only touch the Worker named `bbg-live`, the KV namespace `bbg-itick`, and the dashboard's Settings dialog.
- Do not delete, rename or reconfigure anything else in my Cloudflare account. Do not change plans, billing,
  domains, DNS or account settings, and do not accept anything that costs money. If a page asks for payment or a
  plan upgrade, stop and ask me.
- **Never type, reveal, copy or change my iTick API key.** If the secret `ITICK_API_KEY` is missing, stop and ask
  me to enter it myself.
- If the Cloudflare screens don't match these steps (Cloudflare renames buttons often), look for the closest
  equivalent; if you can't find it, stop and describe what you see.
- Before clicking **Deploy** or **Save** anywhere, tell me what you are about to save.

## Part 1: Replace the Worker code with the latest version
1. Open a new tab: https://raw.githubusercontent.com/JestersDevils/bbg-board/main/worker/live-proxy.js
2. Check that it is JavaScript code that starts with `// Cloudflare Worker (free plan)` and contains
   `async scheduled(event, env, ctx)` and `itick_mode`. Select all the text on the page and copy it.
3. Go to https://dash.cloudflare.com/ → **Workers & Pages** (in the left sidebar, possibly under **Compute**) →
   open the Worker **bbg-live**.
4. Click **Edit code** (top right). In the code editor, click inside the code, select all (Ctrl+A or Cmd+A), delete
   it, and paste the copied code.
5. Check the editor now starts with `// Cloudflare Worker (free plan)` and ends with `};`. Click **Deploy** and
   confirm. Go back to the Worker's page.

## Part 2: Check the Worker's settings (don't change what is already right)
On the `bbg-live` Worker page, open the **Settings** tab.

1. **Variables and Secrets:** there must be a secret named `ITICK_API_KEY` (its value is hidden; leave it alone).
   If it is missing, stop and ask me to add it.
2. **Bindings:** there must be a **KV namespace** binding with variable name exactly `ITICK_KV`, pointing to the
   namespace `bbg-itick`.
   - If it is missing: first make sure the namespace exists (left sidebar → **Storage & Databases** → **KV**;
     if there is no `bbg-itick`, click **Create**, name it `bbg-itick`, create it). Then back on the Worker:
     **Settings** → **Bindings** → **Add** → **KV namespace** → variable name `ITICK_KV`, namespace `bbg-itick` →
     **Add binding** / **Deploy**.
3. **Trigger Events** (or **Triggers** → **Cron Triggers**): there must be a cron trigger `*/2 * * * *`
   (every 2 minutes).
   - If it is missing: **Add** → **Cron Triggers** → custom schedule `*/2 * * * *` → **Add** / **Deploy**.
   - If there are other cron triggers on this Worker, tell me about them; do not delete them.

## Part 3: Test the Worker
1. Wait about 2 minutes after Part 2 so the first scheduled run can happen.
2. Open: https://bbg-live.123glenlivett.workers.dev/live?symbols=ES=F,NQ=F,YM=F,RTY=F,CL=F,%5EVIX
3. Read the JSON and report:
   - `"itick_mode"` should be `"scheduled + KV"` (this confirms the new code and the KV binding).
   - `"source"` should be `"iTick + Yahoo"`.
   - `ES=F`, `NQ=F`, `YM=F`, `RTY=F` and `CL=F` should have `"src":"iTick"`; `^VIX` has `"src":"Yahoo"`.
   - `"errors"` should be `{}`.
4. If `"errors"` mentions `no scheduled run yet`, wait 2 more minutes and reload once. If it still says that,
   re-check the cron trigger and the `ITICK_KV` binding in Part 2.
   If it mentions `429` or `too much`, that is iTick's rate limit; wait 2 minutes and reload once.
   If it mentions `Invalid API key`, stop and tell me (I'll re-enter the key myself).

## Part 4: Connect the dashboard
1. Open https://jestersdevils.github.io/bbg-board/ and wait for it to load.
2. Click **⚙ SETTINGS** (top right).
3. In the **Live streaming** section:
   - Make sure **Stream live prices** is ticked.
   - Set **Live quote proxy URL** to exactly `https://bbg-live.123glenlivett.workers.dev`
   - Leave **Proxy poll every (seconds)** blank or 15.
   - Don't change any other field.
4. Click **SAVE**.
5. Wait 30 seconds, then click **FEEDS** in the header. In the dialog, find **Quote relay** under
   "Live feeds (this browser)" and report its status and detail text. It should say *working* and mention
   *iTick + Yahoo via relay*.
6. Close the dialog. In the **Index Futures** window, report the ES, NQ, YM and RTY prices you see.

## Final report
Tell me, briefly:
- Whether the new code was deployed (Part 1).
- What you found or changed for the secret, the KV binding and the cron trigger (Part 2).
- The test results from Part 3 (`itick_mode`, `source`, which symbols came from iTick, any errors).
- The Quote relay status and the futures prices from Part 4.
- Anything you couldn't do, and why.
