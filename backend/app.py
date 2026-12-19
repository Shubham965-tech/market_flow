"""Dhan-only read-only backend. Run exactly one process per Dhan account."""
import asyncio
import json
import logging
import os
import time
from contextlib import asynccontextmanager, suppress
from datetime import date, datetime
from typing import Literal

from fastapi import FastAPI, HTTPException, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware

from dhan_live import Live, load_env
from market import IST
from session import session_open

log = logging.getLogger('uvicorn.error')
load_env()
live = Live()
ORIGINS = {x.strip() for x in os.getenv(
    'CORS_ORIGINS', 'http://localhost:5173,http://127.0.0.1:5173'
).split(',') if x.strip()}
HEARTBEAT = 2
STOCK_BOOK_INTERVAL = .1


class MarketPulse:
    def __init__(self):
        self.event = asyncio.Event()

    def notify(self):
        event = self.event
        self.event = asyncio.Event()
        event.set()


@asynccontextmanager
async def lifespan(app):
    feed = live
    loop = asyncio.get_running_loop()
    pulse = MarketPulse()
    app.state.market_pulse = pulse
    feed.on_publish = lambda: loop.call_soon_threadsafe(pulse.notify)
    feed.start()
    try:
        yield
    finally:
        feed.on_publish = None
        feed.stop.set()
        feed.publish_wake.set()
        if feed.cache_started:
            await asyncio.to_thread(feed.persist)


app = FastAPI(lifespan=lifespan)
app.add_middleware(CORSMiddleware, allow_origins=list(ORIGINS),
                   allow_methods=['GET'], allow_headers=['*'])


def market_snapshot():
    with live.lock:
        data, cached = live.display()
        if data is None and live.constituents:
            data = dict(universe='NIFTY 500', constituentCount=len(live.constituents), breadth={'Total': 0},
                        advances=[], declines=[], otherStocks=live.constituents)
        now = datetime.now(IST)
        last_stock = live.last_stock_received
        age = round((now.timestamp()-last_stock)*1000) if last_stock else None
        trade_age = live.equity_trade_age_ms(now.timestamp())
        sockets = live.connections
        expected = live.expected_sockets
        errors = live.socket_errors.copy()
        error = live.error or next(iter(errors.values()), None)
        if not session_open() and (data or not error):
            status = 'closed'
        elif not data or not data['breadth']['Total']:
            status = 'error' if error else 'waiting'
        elif cached or not sockets or age is None or age > 15000 or (
            now-datetime.fromisoformat(data.get('stockTimestamp') or data['timestamp'])
        ).total_seconds() > 60:
            status = 'stale'
        elif error or sockets < expected or (trade_age is not None and trade_age > 15000):
            status = 'partial'
        else:
            status = 'connected'
        info = dict(stage=live.stage, connectedSockets=sockets, expectedSockets=expected,
                    lastStockPacketAgeMs=age, latestEquityTradeAgeMs=trade_age,
                    socketErrors=errors, lastRankingMs=live.publish_ms)
        body = dict(mode='market', source='Market data', status=status, data=data,
                    cached=cached, error=error, stream=info)
        return body, (live.rev, status, cached, error, errors, info['stage'])


def payload():
    with live.lock:
        body, _ = market_snapshot()
        body['stream'] = live.status()
        return body


@app.get('/api/market')
def market():
    return payload()


@app.get('/api/health')
def health():
    return {'ok': True, 'status': market_snapshot()[0]['status'], 'source': 'Market data'}


@app.get('/api/feed/status')
def status():
    return live.status()


@app.get('/api/constituents')
def constituents():
    with live.lock:
        directory = live.constituents
    if not directory:
        raise HTTPException(503, 'Nifty 500 directory is unavailable')
    return {'stocks': directory}


@app.get('/api/history')
def history(segment: str, id: int, day: str):
    return live.candles(segment, id, day)


@app.get('/api/chart-history')
def chart_history(segment: str, id: int, interval: Literal['1m', '5m', '15m', '1H', '1D'] = '1D',
                  before: date | None = None):
    return live.chart_history(segment, id, interval, before)


@app.get('/api/order-block-context')
def order_block_context(segment: str, id: int, day: str):
    return live.order_block_context(segment, id, day)


@app.get('/api/company-info')
def company_info(segment: str, id: int):
    feed = live
    with feed.lock:
        eligible = segment == 'NSE_EQ' and (segment, id) in feed.master
    if not eligible:
        raise HTTPException(404, 'Stock is outside the Nifty 500 universe')
    if feed.credentials() is None:
        raise HTTPException(503, 'Market data credentials are unavailable')
    data = feed.company_info(segment, id)
    if data is None:
        raise HTTPException(502, 'Company information is temporarily unavailable')
    return data


@app.get('/api/depth')
def depth(id: int, segment: str = 'NSE_EQ'):
    return live.request_depth(id, segment)


async def authorized(ws):
    origin = ws.headers.get('origin')
    if origin and origin not in ORIGINS:
        await ws.close(code=1008)
        return False
    await ws.accept()
    return True


async def stream_loop(ws, build, encode, *, interval=.05, change_event=None, on_message=None):
    # Leave one receive pending across updates so timeouts cannot consume messages.
    reader = asyncio.create_task(ws.receive())
    marker = previous = None
    next_heartbeat = 0
    try:
        while True:
            changed = change_event() if change_event else None
            body, current = await asyncio.to_thread(build)
            if marker != current or time.monotonic() >= next_heartbeat:
                encoded = await asyncio.to_thread(encode, body, previous)
                await asyncio.wait_for(ws.send_text(encoded), timeout=5)
                previous, marker = body, current
                next_heartbeat = time.monotonic()+HEARTBEAT
            update = asyncio.create_task(changed.wait()) if changed else None
            try:
                pending = {reader, update} if update else {reader}
                done, _ = await asyncio.wait(pending, timeout=interval, return_when=asyncio.FIRST_COMPLETED)
            finally:
                if update:
                    update.cancel()
                    with suppress(asyncio.CancelledError):
                        await update
            if reader in done:
                message = reader.result()
                if message['type'] == 'websocket.disconnect':
                    return
                text = message.get('text', '')
                if text == 'refresh':
                    marker = previous = None
                if on_message:
                    on_message(text)
                reader = asyncio.create_task(ws.receive())
    except WebSocketDisconnect:
        pass
    except Exception as exc:
        log.warning('Browser stream %s failed: %s', ws.url.path, type(exc).__name__)
        with suppress(Exception):
            await ws.close(code=1011, reason='Backend stream error; check terminal')
    finally:
        reader.cancel()
        with suppress(asyncio.CancelledError, Exception):
            await reader


def encode_json(body):
    return json.dumps(body, separators=(',', ':'), allow_nan=False)


def market_row_patch(row, old_row):
    """Send changed fields and only the changed tail of the sparkline."""
    changes = {key: value for key, value in row.items() if key not in old_row or old_row[key] != value}
    removed = [key for key in old_row if key not in row]
    patch = {'id': row['id']}
    history = changes.get('history')
    old_history = old_row.get('history')
    if isinstance(history, list) and isinstance(old_history, list):
        prefix = 0
        for old_point, point in zip(old_history, history):
            if old_point != point:
                break
            prefix += 1
        patch['historyTail'] = [prefix, history[prefix:]]
        changes.pop('history')
    if changes:
        patch['fields'] = changes
    if removed:
        patch['removed'] = removed
    return patch


def encode_market_delta(body, previous, *, compact=False):
    data = body['data']
    old = previous['data'] if previous else None
    if not old or not data or previous['cached'] != body['cached']:
        return encode_json({**body, 'type': 'snapshot'})
    patch = {}
    if old is not data:
        groups = ('advances', 'declines', 'otherStocks')
        patch = {k:v for k,v in data.items() if k not in groups and old.get(k) != v}
        old_rows = {r['id']:r for group in groups for r in old.get(group, [])}
        rows = []
        row_patches = []
        for group in groups:
            ids = [r['id'] for r in data.get(group, [])]
            if ids != [r['id'] for r in old.get(group, [])]:
                patch[group] = ids
            for row in data.get(group, []):
                old_row = old_rows.get(row['id'])
                if row == old_row:
                    continue
                if compact and old_row is not None:
                    row_patches.append(market_row_patch(row, old_row))
                    continue
                if old_row and row.get('history') == old_row.get('history'):
                    row = {k:v for k,v in row.items() if k != 'history'}
                rows.append(row)
        if rows:
            patch['rows'] = rows
        if row_patches:
            patch['rowPatches'] = row_patches
    return encode_json({**body, 'type': 'delta', 'data': patch})


def encode_stock_delta(body, previous):
    row = body['row']
    old = previous['row'] if previous else None
    if previous is None or (row is None) != (old is None):
        return encode_json({**body, 'type': 'snapshot'})
    patch = {'type': 'delta', 'status': body['status']}
    if row != old:
        patch['rowPatch'] = market_row_patch(row, old)
    book, old_book = body['book'], previous['book']
    if any(book.get(k) != old_book.get(k) for k in book.keys() | old_book.keys() if k != 'ageSeconds'):
        patch['book'] = book
    elif book.get('ageSeconds') != old_book.get('ageSeconds'):
        patch['bookAgeSeconds'] = book.get('ageSeconds')
    return encode_json(patch)


@app.websocket('/ws/market')
async def market_stream(ws: WebSocket, delta: bool = False, compact: bool = False):
    if not await authorized(ws):
        return

    def on_message(text):
        if text in ('sort:displacement', 'sort:pct', 'sort:value', 'sort:volume'):
            metric = text.split(':')[1]
            with live.lock:
                if live.depth_sort != metric:
                    live.depth_sort = metric
                    live.depth_wake.set()

    def encode(body, previous):
        if delta:
            return encode_market_delta(body, previous, compact=compact)
        return encode_json({**body, 'stream': live.status()})

    pulse = getattr(ws.app.state, 'market_pulse', None)
    await stream_loop(ws, market_snapshot, encode, interval=.25,
                      change_event=(lambda: pulse.event) if pulse else None, on_message=on_message)


@app.websocket('/ws/stock')
async def stock_stream(ws: WebSocket, segment: str, id: int, compact: bool = False):
    if not await authorized(ws):
        return
    if segment not in ('NSE_EQ', 'BSE_EQ'):
        await ws.close(code=1008)
        return

    feed = live
    key = (segment, id)
    loop = asyncio.get_running_loop()
    pulse = MarketPulse()
    book = {}
    next_book = 0

    def notify():
        loop.call_soon_threadsafe(pulse.notify)

    def on_message(text):
        nonlocal next_book
        if text == 'refresh':
            next_book = 0

    def build():
        nonlocal book, next_book
        with feed.lock:
            now = time.monotonic()
            if now >= next_book:
                feed.focus_stock(key)
                book = feed.request_depth(id, segment)
                next_book = now + STOCK_BOOK_INTERVAL
            row = feed.stock(segment, id)
            status = feed.stock_status(key, row)
        body = {'row': row, 'book': book, 'status': status}
        # Age alone can ride the heartbeat. Compare levels as data, without stringifying.
        marker = (row, status, {k:v for k,v in book.items() if k != 'ageSeconds'})
        return body, marker

    with feed.lock:
        feed.stock_listeners[key].add(notify)
    try:
        encode = encode_stock_delta if compact else lambda body, _: encode_json(body)
        await stream_loop(ws, build, encode, interval=STOCK_BOOK_INTERVAL,
                          change_event=lambda: pulse.event, on_message=on_message)
    finally:
        with feed.lock:
            listeners = feed.stock_listeners[key]
            listeners.discard(notify)
            if not listeners:
                del feed.stock_listeners[key]


if __name__ == '__main__':
    import uvicorn
    uvicorn.run(app, host=os.getenv('HOST', '127.0.0.1'), port=int(os.getenv('PORT', '3000')),
                log_level='info', access_log=False)
