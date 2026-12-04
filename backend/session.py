"""Regular cash-market schedule, not a broker trading-status signal.
2026 calendar: NSE/CMTR/71775 (2025-12-12). Configure subsequent years,
exchange amendments or special sessions locally; no exchange API calls.
"""
import os
from datetime import datetime, time
from market import IST
HOLIDAYS_2026 = {'2026-'+d for d in ('01-26','03-03','03-26','03-31','04-03','04-14','05-01','05-28','06-26','09-14','10-02','10-20','11-10','11-24','12-25')}

def session_open(now=None):
    now=(now or datetime.now(IST)).astimezone(IST)
    day=now.date().isoformat(); local=now.time()
    # Explicit override for Muhurat trading, special Saturday sessions, etc.
    for item in os.getenv('MARKET_SPECIAL_SESSIONS','').split(';'):
        parts=item.strip().split(',')
        if len(parts)==3 and parts[0]==day:
            try:return time.fromisoformat(parts[1])<=local<time.fromisoformat(parts[2])
            except ValueError:continue
    extra={x.strip() for x in os.getenv('MARKET_HOLIDAYS','').split(',') if x.strip()}
    return now.weekday()<5 and day not in HOLIDAYS_2026|extra and time(9,15)<=local<time(15,30)
