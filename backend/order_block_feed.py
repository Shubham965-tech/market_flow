"""Bounded NSE candles for the cross-stock order-block scanner."""
from collections import defaultdict, deque
from uuid import uuid4

# 60 candles of block age, the origin/breakout baseline, and a small margin.
HISTORY_MINUTES = 75


class OrderBlockFeed:
    """Aggregate observed trades. Call under the market feed lock."""

    def __init__(self):
        self.generation = uuid4().hex
        self.cursor = 0
        self.latest = {}
        self.active = {}
        self.completed = defaultdict(lambda: deque(maxlen=HISTORY_MINUTES))

    def record(self, sid, timestamp, price):
        previous = self.latest.get(sid)
        if previous and timestamp < previous[0]:
            return
        self.latest[sid] = (timestamp, price)
        end = (int(timestamp) // 60 + 1) * 60
        current = self.active.get(sid)
        if current is None or current[0] < end:
            if current is not None and current[5]:
                self.cursor += 1
                self.completed[sid].append((self.cursor, tuple(current[:5])))
            # The first minute starts partway through a socket session.
            self.active[sid] = [end, price, price, price, price, current is not None]
        else:
            current[2] = max(current[2], price)
            current[3] = min(current[3], price)
            current[4] = price

    def updates(self, after, now):
        candles = [
            (sid, [bar for sequence, bar in series if sequence > after])
            for sid, series in self.completed.items() if series[-1][0] > after
        ]
        quotes = [(sid, timestamp, price) for sid, (timestamp, price) in self.latest.items()
                  if -2 <= now - timestamp <= 60]
        return candles, quotes
