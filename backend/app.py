"""Dhan-only read-only backend. Run exactly one process per Dhan account."""
import asyncio, json, os, time, logging
from contextlib import suppress
log=logging.getLogger("uvicorn.error")
from contextlib import asynccontextmanager
from datetime import datetime
from market import IST
from session import session_open
from fastapi import FastAPI, WebSocket, WebSocketDisconnect, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from dhan_live import Live, load_env
load_env()
live=Live()
ORIGINS={x.strip() for x in os.getenv('CORS_ORIGINS','http://localhost:5173,http://127.0.0.1:5173').split(',') if x.strip()}
INTERVAL=max(.1,min(1,float(os.getenv('BROADCAST_SECONDS','0.25'))))
@asynccontextmanager
async def lifespan(app):
    live.start()
    yield
    live.stop.set()
    if live.cache_started:await asyncio.to_thread(live.persist)
app=FastAPI(lifespan=lifespan)
app.add_middleware(CORSMiddleware,allow_origins=list(ORIGINS),allow_methods=['GET'],allow_headers=['*'])
def payload():
    with live.lock:
        info=live.status(); data,cached=live.display()
        age=info['lastStockPacketAgeMs']; errors=info['socketErrors']; error=info['error'] or next(iter(errors.values()),None)
        if not session_open() and (data or not error):
            status='closed'
        elif not data or not data['breadth']['Total']:
            status='error' if error else 'waiting'
            # Preserve available Dhan index prices even before equities are rankable.
        elif cached or not info['connectedSockets'] or age is None or age>15000 or (datetime.now(IST)-datetime.fromisoformat(data.get('stockTimestamp') or data['timestamp'])).total_seconds()>60:
            status='stale'
        elif error or info['connectedSockets']<info['expectedSockets']:
            status='partial'
        else: status='connected'
        return {'mode':'dhan','source':'DhanHQ','status':status,'data':data,'cached':cached,'error':error,'stream':info}
@app.get('/api/market')
def market():return payload()
@app.get('/api/health')
def health():return {'ok':True,'status':payload()['status'],'source':'DhanHQ'}
@app.get('/api/dhan/status')
def status():return live.status()
@app.get('/api/history')
def history(segment:str,id:int,day:str):return live.candles(segment,id,day)
@app.get('/api/depth')
def depth(id:int,segment:str='NSE_EQ'):return live.request_depth(id,segment)
async def authorized(ws):
    origin=ws.headers.get('origin')
    if origin and origin not in ORIGINS:
        await ws.close(code=1008);return False
    await ws.accept();return True
async def send(ws,body):
    await asyncio.wait_for(ws.send_text(json.dumps(body,separators=(',',':'),allow_nan=False)),timeout=5)
async def stream_loop(ws, build, interval=INTERVAL, on_message=None):
    # Keep exactly one pending receive; do not cancel ASGI receives every 250ms.
    reader=asyncio.create_task(ws.receive())
    marker=None;last=0
    try:
        while True:
            body,current=await asyncio.to_thread(build)
            if marker!=current or time.monotonic()-last>=2:
                await send(ws,body);marker=current;last=time.monotonic()
            done,_=await asyncio.wait({reader},timeout=interval)
            if reader in done:
                message=reader.result()
                if message['type']=='websocket.disconnect':return
                if message.get('text')=='refresh':marker=None
                if on_message: on_message(message.get('text',''))
                reader=asyncio.create_task(ws.receive())
    except WebSocketDisconnect:pass
    except Exception as exc:
        log.warning('Browser stream %s failed: %s',ws.url.path,type(exc).__name__)
        with suppress(Exception):await ws.close(code=1011,reason='Backend stream error; check terminal')
    finally:
        reader.cancel()
        with suppress(asyncio.CancelledError,Exception):await reader
@app.websocket('/ws/market')
async def market_stream(ws:WebSocket):
    if not await authorized(ws):return
    def build():
        body=payload()
        return body,(live.rev,body['status'],body['cached'],body['error'],str(body['stream']['socketErrors']))
    def on_message(text):
        if text in ('sort:pct','sort:value','sort:volume'):
            with live.lock:
                metric=text.split(':')[1]
                if live.depth_sort!=metric:live.depth_sort=metric;live.depth_wake.set()
    await stream_loop(ws,build,on_message=on_message)
@app.websocket('/ws/stock')
async def stock_stream(ws:WebSocket,segment:str,id:int):
    if not await authorized(ws):return
    if segment not in ('NSE_EQ','BSE_EQ'):
        await ws.close(code=1008);return
    def build():
        live.focus_stock((segment,id))
        row=live.stock(segment,id)
        book=live.request_depth(id,segment)
        status=live.stock_status((segment,id),row)
        # No full-market diagnostics or sorting on the selected-stock stream.
        body={'row':row,'book':book,'status':status}
        marker=(row.get('tradeTime') if row else None,row.get('price') if row else None,row.get('volume') if row else None,book.get('timestamp'),book.get('status'),book.get('levels'),book.get('reason'),book.get('source'),book.get('totalBuyQty'),book.get('totalSellQty'),str(book.get('bids')),str(book.get('asks')),status)
        return body,marker
    await stream_loop(ws,build,interval=.1)
if __name__=='__main__':
    import uvicorn
    uvicorn.run(app,host=os.getenv('HOST','127.0.0.1'),port=int(os.getenv('PORT','3000')),log_level='info',access_log=False)
