"""Bounded pages of native Dhan candles for the stock history chart."""
from datetime import date, datetime, time, timedelta
from math import isfinite

from market import IST

# Requests for intraday history are limited to 90 calendar days by Dhan.
# Finer intervals use shorter pages to keep chart responses small.
PAGE_DAYS = {'1m': 7, '5m': 30, '15m': 60, '1H': 90, '1D': 730}
INTRADAY_INTERVALS = {'1m': '1', '5m': '5', '15m': '15', '1H': '60'}


def history_window(interval, today, before):
    if interval == '1D':
        earliest = date(1990, 1, 1)
    else:
        earliest = today.replace(year=today.year - 5, day=28 if (today.month, today.day) == (2, 29) else today.day)
    tomorrow = today + timedelta(days=1)
    end = min(before or tomorrow, tomorrow)
    start = max(end - timedelta(days=PAGE_DAYS[interval]), earliest) if end > earliest else earliest
    return start, end, start.isoformat() if start > earliest else None


def chart_bars(payload, start, end, now):
    first = datetime.combine(start, time.min, IST).timestamp()
    last = datetime.combine(end, time.min, IST).timestamp()
    series = [payload.get(key) for key in ('timestamp', 'open', 'high', 'low', 'close')]
    if not all(isinstance(values, list) for values in series):
        raise ValueError('Dhan candle arrays unavailable')
    volumes = payload.get('volume')
    volumes = volumes if isinstance(volumes, list) else []
    bars = {}
    for index, (stamp, opened, high, low, closed) in enumerate(zip(*series)):
        if not all(type(value) in (int, float) and isfinite(value) and value > 0
                   for value in (stamp, opened, high, low, closed)):
            continue
        if not first <= stamp < last or stamp > now or low > min(opened, closed) or high < max(opened, closed):
            continue
        volume = volumes[index] if index < len(volumes) else None
        if type(volume) not in (int, float) or not isfinite(volume) or volume < 0:
            volume = None
        bars[int(stamp)] = {'time': int(stamp), 'open': opened, 'high': high, 'low': low,
                            'close': closed, 'volume': volume}
    return [bars[stamp] for stamp in sorted(bars)]
