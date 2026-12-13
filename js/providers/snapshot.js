// Free data: market.json built every ~10 min by the GitHub Action from Yahoo Finance + U.S. Treasury.
window.MM_SNAPSHOT = {
  label: 'Free snapshot (Yahoo Finance · U.S. Treasury)',
  needsKeys: false,
  async load() {
    let lastErr;
    for (const u of MM_CONFIG.snapshotUrls) {
      try {
        const r = await fetch(u + (u.includes('?') ? '&' : '?') + 't=' + Date.now(), { cache: 'no-store' });
        if (!r.ok) { lastErr = new Error(`Snapshot ${r.status} at ${u}`); continue; }
        const d = await r.json();
        if (!d || !d.quotes) { lastErr = new Error('Snapshot file is empty or malformed.'); continue; }
        return d;
      } catch (e) { lastErr = e; }
    }
    throw new Error('Could not load the market-data snapshot (' + (lastErr ? lastErr.message : 'unknown') + '). It is published by the "Deploy to GitHub Pages" action every ~10 min.');
  },
};
