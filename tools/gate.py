"""Decide whether a scheduled run should build a new snapshot.
Every run while index futures trade (Sunday 5pm to Friday 5pm New York time; cron fires every 5 min);
otherwise only if the last snapshot is 28+ minutes old (so about every 30 min). Pushes and manual runs always build.
Prints run=true|false for $GITHUB_OUTPUT."""
import os, time
from datetime import datetime
from zoneinfo import ZoneInfo

def in_futures_week(t):
    wd, h = t.weekday(), t.hour            # Mon=0 .. Sun=6
    return (wd == 6 and h >= 17) or wd in (0, 1, 2, 3) or (wd == 4 and h < 17)

now = datetime.now(ZoneInfo('America/New_York'))
stamp = os.path.join(os.environ.get('MM_CACHE_DIR', '.cache'), 'last_build')
age = time.time() - os.path.getmtime(stamp) if os.path.exists(stamp) else 1e9
run = os.environ.get('EVENT') != 'schedule' or in_futures_week(now) or age >= 28 * 60
print(f'run={"true" if run else "false"}')
print(f'gate: {now:%a %H:%M} ET, futures week={in_futures_week(now)}, last build {age / 60:.0f} min ago -> run={run}', file=__import__("sys").stderr)
