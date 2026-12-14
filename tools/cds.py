"""CDS data for the Sovereign CDS and Mega-cap CDS windows (source: macrofinance.ai, MACROFINANCE_API_KEY secret).

Output shape (what the page expects):
  {'source': str, 'sovereign': [row], 'corporate': [row], 'note': str}
  row = {'name', 'ticker', 'tenor': '5Y', 'value_bp', 'chg_bp' (1 day), 'chg_1w_bp', 'chg_1m_bp',
         'trend': [[iso_date, bp], ...] (recent history, oldest first), 'as_of': iso timestamp}
"""
import os
from status import mark

KEY = os.environ.get('MACROFINANCE_API_KEY', '').strip()
SOVEREIGNS = ['United States', 'Germany', 'United Kingdom', 'France', 'Italy', 'Spain', 'Japan', 'China', 'Brazil', 'Mexico', 'Turkey', 'South Africa']
MEGACAPS = ['AAPL', 'MSFT', 'NVDA', 'AMZN', 'GOOGL', 'META', 'AVGO', 'TSLA', 'JPM', 'BRK.B']

def fetch_macrofinance():
    # Endpoint details go here once the macrofinance.ai API documentation is available
    # (base URL, auth header, sovereign/corporate CDS paths and response fields).
    raise NotImplementedError('macrofinance.ai CDS endpoints not wired yet (API documentation needed)')

def build(errors):
    if not KEY:
        mark('cds', None, 'MACROFINANCE_API_KEY secret not set'); return None
    try:
        out = fetch_macrofinance()
        mark('cds', True, f"{len(out.get('sovereign', []))} sovereign, {len(out.get('corporate', []))} corporate")
        return out
    except NotImplementedError as e:
        mark('cds', False, str(e)); return None
    except Exception as e:
        errors.append(f'cds: {e}'); mark('cds', False, e); return None
