"""Per-source health for the FEEDS indicator: each data source records ok / failed / not configured."""
import time
STATUS = {}

def mark(name, ok, detail='', at=None):
    """ok: True, False, or None (not configured)."""
    STATUS[name] = {'ok': ok, 'detail': str(detail)[:160], 'at': at if at is not None else time.time()}
