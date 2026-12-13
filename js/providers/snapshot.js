// Free data: market.json built every 5 min (30 min at weekends) by the GitHub Action from Yahoo Finance + U.S. Treasury.
window.MM_SNAPSHOT = {
  label: 'Free snapshot (Yahoo Finance · U.S. Treasury)',
  needsKeys: false,
  async load() {
    // Fetch every copy (local + published) with caches bypassed and keep the newest one.
    const got = await Promise.all(MM_CONFIG.snapshotUrls.map(async (u) => {
      try {
        const r = await fetch(u + (u.includes('?') ? '&' : '?') + 't=' + Date.now(), { cache: 'no-store' });
        if (!r.ok) return { err: `Snapshot ${r.status} at ${u}` };
        const d = await r.json();
        return d && d.quotes ? { d } : { err: 'Snapshot file is empty or malformed.' };
      } catch (e) { return { err: e.message }; }
    }));
    const ok = got.filter((g) => g.d).sort((a, b) => Date.parse(b.d.generated_at || 0) - Date.parse(a.d.generated_at || 0));
    if (ok.length) return ok[0].d;
    const lastErr = got.map((g) => g.err).filter(Boolean).pop();
    throw new Error('Could not load the market-data snapshot (' + (lastErr || 'unknown') + '). It is published by the "Deploy to GitHub Pages" action.');
  },
};
