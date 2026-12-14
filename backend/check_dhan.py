"""Run locally before the dashboard: read-only quote and depth entitlement probe."""
import time,statistics,sys
from collections import Counter
from dhan_live import Live,load_env,subscribe,parse_quote,quote_frames,parse_depth,FeedDisconnect,safe_error
load_env();live=Live()
if live.token_service:live.token_service.refresh()
if live.credentials() is None:sys.exit('Dhan credentials unavailable. Check backend/.env and the token service.')
key=('NSE_EQ',1333)
passed=[]
for label,key,request_code,depth in [('NSE quote',('NSE_EQ',1333),17,False),('NSE full',('NSE_EQ',1333),21,False),('NSE 20-level depth',('NSE_EQ',1333),23,True)]:
    ws=None;count=0;ages=[];sides=set();started=time.monotonic();first=None;codes=Counter();example=None;prev=None
    try:
        ws=live.connect(depth);print(f'{label}: connected in {(time.monotonic()-started)*1000:.0f} ms',flush=True);subscribe(ws,[key],request_code);deadline=time.monotonic()+12
        import websocket
        while time.monotonic()<deadline:
            try:raw=ws.recv()
            except websocket.WebSocketTimeoutException:continue
            if not isinstance(raw,bytes):continue
            if depth:
                for packet in parse_depth(raw):
                    if 'disconnect' in packet:raise FeedDisconnect(packet['disconnect'])
                    sides.add(packet['side']);count+=1
            else:
                for code,packet in quote_frames(raw):
                    codes[code]+=1
                    if isinstance(packet,dict):raise FeedDisconnect(packet['disconnect'])
                    if packet and 'previousClose' in packet[1]:prev=packet[1]['previousClose']
                    if packet and 'tradeTime' in packet[1]:
                        count+=1;ages.append((time.time()-packet[1]['tradeTime'])*1000);example=packet[1]
                        if code==8 and 'depth5' in example:sides.update(k for k in ('bids','asks') if k in example['depth5'])
            if count and first is None:first=(time.monotonic()-started)*1000
        print(f'{label}: {count} packets; first data {round(first) if first is not None else "none"} ms; sides {sorted(sides)}',flush=True)
        if not depth:
            print('Quote response code counts:',dict(codes))
            print('Separate previous close (code 6):',prev)
            if example:print('Latest quote LTP:',example.get('price'),'quote close:',example.get('quoteClose'),'volume:',example.get('volume'))
        if ages:print(f'Median trade age: {statistics.median(ages):.0f} ms (includes trade inactivity and clock precision; not pure network latency).')
        ok=bool(count) and (request_code==17 or sides=={'bids','asks'})
        passed.append(ok)
        if not ok:print('Insufficient data. Check market hours, token validity and Data API entitlement.')
    except Exception as e:
        passed.append(False);print(safe_error(label,e));print('Check network, token and entitlement. No credentials logged.')
    finally:
        if ws:
            try:ws.close()
            except Exception:pass

sys.exit(0 if all(passed) and len(passed)==3 else 1)
