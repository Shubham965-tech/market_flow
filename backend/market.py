"""Display metadata and formatting only; no exchange data fetching."""
from zoneinfo import ZoneInfo
IST=ZoneInfo("Asia/Kolkata")
SECTORS = [('BANKING', 'NIFTY BANK', '▤'), ('IT', 'NIFTY IT', '⌘'), ('AUTO', 'NIFTY AUTO', '◈'), ('PHARMA', 'NIFTY PHARMA', '✚'), ('FMCG', 'NIFTY FMCG', '◇'), ('METAL', 'NIFTY METAL', '⬡'), ('REALTY', 'NIFTY REALTY', '▥'), ('ENERGY', 'NIFTY ENERGY', 'ϟ'), ('MANUFACTURING', 'NIFTY INDIA MANUFACTURING', '⚙'), ('CONSUMER DUR.', 'NIFTY CONSUMER DURABLES', '▣'), ('MIDSMALL IT & TEL', 'NIFTY MIDSMALL IT & TELECOM', '⌁'), ('PSU BANK', 'NIFTY PSU BANK', '♙'), ('DEFENCE', 'NIFTY INDIA DEFENCE', '✧'), ('OIL & GAS', 'NIFTY OIL & GAS', 'ϟ'), ('CEMENT', 'NIFTY CEMENT', '▧'), ('CHEMICALS', 'NIFTY CHEMICALS', '⚗'), ('PRIVATE BANK', 'NIFTY PRIVATE BANK', '▦'), ('INFRA', 'NIFTY INFRASTRUCTURE', '▥'), ('MEDIA', 'NIFTY MEDIA', '▣'), ('HEALTHCARE', 'NIFTY HEALTHCARE INDEX', '✚'), ('FIN. SERVICES', 'NIFTY FINANCIAL SERVICES', '◎')]

def amount_text(v):
    if v is None: return None
    return f'{v/1e7:,.2f} Cr' if abs(v)>=1e7 else f'{v/1e5:,.2f} L' if abs(v)>=1e5 else f'{v:,.0f}'

BENCHMARKS=["NIFTY 50","NIFTY BANK","NIFTY 500","NIFTY MIDCAP 100","NIFTY SMALLCAP 100","INDIA VIX"]
