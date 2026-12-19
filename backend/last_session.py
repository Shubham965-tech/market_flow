"""Atomic, Dhan-only last-session snapshot. Never stores credentials."""
import json, os, math
from pathlib import Path
from datetime import datetime, timedelta, time
from market import IST
from session import session_open
from displacement import positive

def last_session_day(now=None):
    now=(now or datetime.now(IST)).astimezone(IST)
    day=now.date()
    # Special sessions are considered through session_open, including weekends.
    for _ in range(370):
        for minute in range(0,1440,15):
            t=datetime.combine(day,time(minute//60,minute%60),IST)
            if t<=now and session_open(t):return day
        day-=timedelta(days=1)
    return None

def read_snapshot(path):
    try:
        obj=json.loads(Path(path).read_text())
        data=obj['data']
        if obj.get('version')!=1 or obj.get('source')!='DhanHQ' or not data['breadth']['Total']:return None
        datetime.fromisoformat(data['stockTimestamp'])
        return obj
    except (OSError,ValueError,TypeError,KeyError):return None

def write_snapshot(path,obj):
    path=Path(path);path.parent.mkdir(parents=True,exist_ok=True)
    temp=path.with_suffix('.tmp')
    with open(temp,'w') as f:json.dump(obj,f,separators=(',',':'),allow_nan=False)
    os.replace(temp,path)

def number(v):
    try:
        v=float(v);return v if math.isfinite(v) else None
    except (ValueError,TypeError):return None

def snapshot_quote(raw,day,now):
    """REST net_change is price minus previous close, not percent.
    Never interpret after-hours OHLC.close as the previous close.
    Require a real last trade timestamp and the target session date.
    """
    try:t=datetime.strptime(raw['last_trade_time'],'%d/%m/%Y %H:%M:%S').replace(tzinfo=IST)
    except (KeyError,TypeError,ValueError):return None
    if t.date()!=day or t.timestamp()>now+60:return None
    p=number(raw.get('last_price'));change=number(raw.get('net_change'))
    if p is None or p<=0 or change is None or p-change<=0:return None
    q=dict(price=p,tradeTime=int(t.timestamp()),previousClose=round(p-change,6),previousCloseSource='restNetChange')
    for name,rawval in [('atp',raw.get('average_price')),('volume',raw.get('volume'))]+[(k,(raw.get('ohlc') or {}).get(k)) for k in ('open','high','low')]:
        v=number(rawval)
        if v is not None and v>=0:q[name]=v
    return q

def percent_change(ltp, previous_close):
    if not positive(ltp) or not positive(previous_close):
        return None
    return (ltp - previous_close) / previous_close * 100


def quote_change(quote, historical_close, *, market_open, stale_code6=False):
    price = quote.get('price')
    close = quote.get('previousClose')
    source = quote.get('previousCloseSource')
    # End-of-day REST snapshots can already measure net change from the new close.
    reset_rest_close = (not market_open and source == 'restNetChange' and positive(close)
                        and positive(price) and math.isclose(price, close, rel_tol=1e-7))
    if stale_code6 or reset_rest_close:
        close = None
    if positive(historical_close) and (not positive(close) or (
        not market_open and source not in ('code6', 'dailyClose', 'historicalClose')
    )):
        close, source = historical_close, 'historicalClose'
    pct = percent_change(price, close)
    if pct is None:
        return dict(previousClose=None, previousCloseSource=None, pct=None, change=None)
    return dict(previousClose=close, previousCloseSource=source, pct=round(pct, 6), change=price - close)

def prefer_cache(data,cache):
    if not cache:return False
    if not data or not data.get('breadth',{}).get('Total'):return True
    current=data.get('stockTimestamp',data.get('timestamp',''));old=cache['data']['stockTimestamp']
    if current[:10]!=old[:10]:return current[:10]<old[:10]
    return (data['breadth']['Total']<cache['data']['breadth']['Total'] and not (data.get('uniqueBreadth') and not cache['data'].get('uniqueBreadth'))) or current<old
