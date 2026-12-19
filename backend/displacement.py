"""Daily range baselines and session-open displacement."""
from datetime import datetime
from math import isfinite
from statistics import fmean

from market import IST

FALLBACK_ADR = 2.0


def positive(value):
    return type(value) in (float, int) and isfinite(value) and value > 0


def daily_reference(payload, session, prior_session):
    ranges = {}
    previous_close = None
    for stamp, high, low, close in zip(*(payload[key] for key in ('timestamp', 'high', 'low', 'close'))):
        if not positive(stamp) or not positive(close):
            continue
        day = datetime.fromtimestamp(stamp, IST).date()
        if day >= session:
            continue
        if day == prior_session:
            previous_close = close
        if positive(high) and positive(low) and high >= low:
            ranges[day] = (high - low) / close * 100
    recent = sorted(ranges)[-20:]
    adr = fmean(ranges[day] for day in recent) if len(recent) >= 15 else None
    return (adr, len(recent)), previous_close


def displacement_fields(price, opened, baseline=(None, 0)):
    if not positive(price) or not positive(opened):
        return {}
    adr, sessions = baseline
    fallback = not positive(adr)
    adr = FALLBACK_ADR if fallback else adr
    from_open = (price / opened - 1) * 100
    return dict(fromOpen=from_open, adr20=adr, adr20Sessions=sessions,
                adr20Fallback=fallback, displacement=round(from_open / adr, 2))


def displacement_leaders(rows, limit=20):
    scored = [row for row in rows if 'displacement' in row]
    bullish = [row for row in scored if row['fromOpen'] > 0]
    bearish = [row for row in scored if row['fromOpen'] <= 0]
    return (
        sorted(bullish, key=lambda row: (-row['displacement'], row['symbol'], row['id']))[:limit],
        sorted(bearish, key=lambda row: (row['displacement'], row['symbol'], row['id']))[:limit],
    )
