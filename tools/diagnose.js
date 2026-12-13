// Loads the live site in headless Chromium with dummy keys and reports what happened.
const { chromium } = require('playwright');
const URL = process.argv[2] || 'https://jestersdevils.github.io/bbg-board/';
(async () => {
  const b = await chromium.launch();
  const p = await b.newPage();
  const log = (...a) => console.log(...a);
  p.on('console', (m) => log('[console.' + m.type() + ']', m.text()));
  p.on('pageerror', (e) => log('[pageerror]', e.message));
  p.on('requestfailed', (r) => log('[requestfailed]', r.url().slice(0, 90), r.failure() && r.failure().errorText));
  p.on('response', (r) => { if (!r.url().startsWith('data:')) log('[response]', r.status(), r.url().slice(0, 90)); });
  await p.addInitScript(() => localStorage.setItem('mm.settings.v1', JSON.stringify({ keyId: 'DUMMYKEY', secret: 'DUMMYSECRET' })));
  await p.goto(URL, { waitUntil: 'load' });
  await p.waitForTimeout(8000);
  log('=== error banner:', await p.textContent('#error').catch(() => 'n/a'));
  log('=== status:', await p.textContent('#status').catch(() => 'n/a'));
  for (const sel of ['#news-list li', '#cal-rows tr', '#ind-rows tr', '#oc-rows tr', '#fut-rows tr']) log('=== count', sel, await p.locator(sel).count());
  log('=== news first:', (await p.textContent('#news-list li').catch(() => 'n/a')).slice(0, 160));
  log('=== ind first:', (await p.textContent('#ind-rows tr').catch(() => 'n/a')).slice(0, 160));
  log('=== cal note:', await p.textContent('#cal-note').catch(() => 'n/a'));
  await p.screenshot({ path: 'diagnose.png', fullPage: true });
  await b.close();
})();
