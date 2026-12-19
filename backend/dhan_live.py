"""Read-only Dhan v2 market streaming. No trading endpoints."""
import csv, io, json, os, math, ssl, struct, threading, time, statistics, re
from collections import defaultdict, deque
from concurrent.futures import Future
from itertools import islice
from datetime import datetime, timedelta, time as clock_time
from http.client import HTTPException as HTTPReadError
from pathlib import Path
from urllib.parse import urlencode, quote
from urllib.error import HTTPError
from urllib.request import Request, urlopen
from market import IST, SECTORS, BENCHMARKS, amount_text
from analytics import MIN_TURNOVER, calculate
from history import epoch, thin
from session import session_open
from last_session import read_snapshot,write_snapshot,prefer_cache,last_session_day,snapshot_quote,percent_change,quote_change
from identity import unique_rows, valid_isin
from universe import load_constituents, restrict_master, fingerprint
from dhan_credentials import Credentials, DEFAULT_TOKEN_URL, ProfnittTokens
from chart_history import INTRADAY_INTERVALS, chart_bars, history_window
from displacement import daily_reference, displacement_fields, displacement_leaders, positive

ROOT=Path(__file__).resolve().parent
MASTER='https://images.dhan.co/api-data/api-scrip-master.csv'
SEG={1:'NSE_EQ',4:'BSE_EQ',0:'IDX_I'}
COMPANY_INFO_SECTIONS = ('CO', 'RATIOS', 'SHP')
COMPANY_INFO_KEYS = {
    'co': 'CO', 'companyoverview': 'CO',
    'ratios': 'RATIOS', 'returnratios': 'RATIOS',
    'shp': 'SHP', 'shareholdingpattern': 'SHP',
}
COMPANY_INFO_TTL = 900
SNAPSHOT_RECOVERY_SECONDS = 3

def load_env():
    p=ROOT/'.env'
    if p.exists():
        for line in p.read_text().splitlines():
            if '=' in line and not line.lstrip().startswith('#'):
                k,v=line.split('=',1); os.environ.setdefault(k.strip(),v.strip().strip('"').strip("'"))

class FeedDisconnect(Exception):
    def __init__(self,code): self.code=code

def safe_error(prefix,e):
    if isinstance(e,FeedDisconnect):return f'{prefix}: Upstream disconnect code {e.code}'
    code=getattr(e,'status_code',None) or getattr(e,'code',None)
    return f'{prefix}: {type(e).__name__}'+(f' (HTTP {code})' if isinstance(code,int) else '')

def dhan_auth_error(exc):
    if isinstance(exc, FeedDisconnect):
        return exc.code in (807, 808, 809, 810)
    if getattr(exc, 'status_code', None) == 401:
        return True
    if not isinstance(exc, HTTPError):
        return False
    if exc.code == 401:
        return True
    if exc.code not in (400, 403):
        return False
    try:
        body = json.loads(exc.read(4096))
        message = str(body.get('errorMessage', '')).strip().lower()
        return body.get('errorCode') == 'DH-901' or message.rstrip('.') in {
            'invalid token', 'access token is invalid', 'access token is expired', 'token expired',
        }
    except (AttributeError, OSError, ValueError, HTTPReadError):
        return False

def dhan_json(credentials, url, payload, timeout, **json_options):
    req = Request(url, data=json.dumps(payload).encode(), method='POST',
                  headers={'Content-Type': 'application/json', 'Accept': 'application/json',
                           'access-token': credentials.token, 'client-id': credentials.client})
    with urlopen(req, timeout=timeout, context=tls()) as response:
        return json.load(response, **json_options)

def tls():
    context = ssl.create_default_context()
    try:
        import certifi
    except ImportError:
        return context
    context.load_verify_locations(cafile=certifi.where())
    return context

def broadcast_interval():
    return max(.02, min(1, float(os.getenv("NIFTY500_BROADCAST_SECONDS", "0.033"))))


def parse_quote(data):
    if len(data)<8: return None
    code,length,seg,sid=struct.unpack_from('<BHBi',data)
    if code==50 and len(data)>=10:return {'disconnect':struct.unpack_from('<H',data,8)[0]}
    key=(SEG.get(seg),sid)
    if not key[0]: return None
    if code==6 and len(data)>=16:
        return key,{'previousClose':struct.unpack_from('<f',data,8)[0]}
    if code==4 and len(data)>=50:
        p,q,t,atp,vol,sell,buy,o,c,h,l=struct.unpack_from('<fHIfIIIffff',data,8)
        return key,dict(price=p,tradeTime=t,atp=atp,volume=vol,open=o,high=h,low=l,quoteClose=c)
    if code==8 and len(data)>=162:
        p,q,t,atp,vol,sell,buy,oi,oi_high,oi_low,o,c,h,l=struct.unpack_from('<fHIfIIIIIIffff',data,8)
        bids=[];asks=[]
        for bq,aq,bo,ao,bp,ap in struct.iter_unpack('<IIHHff',data[62:162]):
            if bq and math.isfinite(bp) and bp>0:bids.append(dict(price=round(bp,4),quantity=bq,orders=bo))
            if aq and math.isfinite(ap) and ap>0:asks.append(dict(price=round(ap,4),quantity=aq,orders=ao))
        return key,dict(price=p,tradeTime=t,atp=atp,volume=vol,open=o,high=h,low=l,quoteClose=c,depth5=dict(bids=bids,asks=asks,totalBuyQty=buy,totalSellQty=sell))
    if code==2 and len(data)>=16:
        p,t=struct.unpack_from('<fI',data,8);return key,dict(price=p,tradeTime=t)
    return None


def quote_frames(data):
    """Decode every packet in a frame; preserve single-packet compatibility."""
    offset=0
    while offset+8<=len(data):
        code,length,seg,sid=struct.unpack_from('<BHBi',data,offset)
        if length<8 or offset+length>len(data):
            raise ValueError('Invalid quote packet length')
        yield code,parse_quote(data[offset:offset+length])
        offset+=length
    if offset!=len(data):raise ValueError('Trailing quote bytes')


def intraday_quote_close(fields, now):
    # Integration reports indicate the close field can be prior close intraday.
    # Do not use it after close, where it may become the current session close.
    c=fields.get('quoteClose');t=fields.get('tradeTime')
    if not c or not math.isfinite(c) or c<=0 or not t:return None
    received=datetime.fromtimestamp(now,IST);traded=datetime.fromtimestamp(t,IST)
    if received.date()!=traded.date() or not clock_time(9,15)<=received.time()<clock_time(15,30) or not clock_time(9,15)<=traded.time()<clock_time(15,30):return None
    return c

def parse_depth(data):
    offset=0; out=[]
    while offset+12<=len(data):
        n,code,seg,sid,seq=struct.unpack_from('<HBBiI',data,offset)
        if n<12 or offset+n>len(data): raise ValueError('Invalid depth length')
        if code==50 and n>=14:out.append({'disconnect':struct.unpack_from('<H',data,offset+12)[0]})
        elif code in (41,51) and n==332:
            levels=[]
            for p,q,o in struct.iter_unpack('<dII',data[offset+12:offset+n]):
                if math.isfinite(p) and p>0 and q>0:levels.append(dict(price=p,quantity=q,orders=o))
            out.append(dict(key=(SEG.get(seg),sid),side='bids' if code==41 else 'asks',levels=levels))
        offset+=n
    if offset!=len(data):raise ValueError('Trailing depth bytes')
    return out

def rest_depth(raw):
    """Normalize Dhan REST depth. Do not interpret last_trade_time as book time."""
    depth=raw.get('depth') if isinstance(raw,dict) else None
    if not isinstance(depth,dict):return None
    out={}
    for src,dst in (('buy','bids'),('sell','asks')):
        items=depth.get(src)
        if not isinstance(items,list) or len(items)>5:return None
        levels=[]
        for item in items:
            try:
                price=float(item['price']);qty=float(item['quantity']);orders=float(item['orders'])
                if not all(map(math.isfinite,(price,qty,orders))) or min(price,qty,orders)<0 or not qty.is_integer() or not orders.is_integer():return None
                if qty and not price:return None
                if qty:levels.append(dict(price=round(price,4),quantity=int(qty),orders=int(orders)))
            except (ValueError,TypeError,KeyError,OverflowError):return None
        out[dst]=sorted(levels,key=lambda x:x['price'],reverse=dst=='bids')
    if out['bids'] and out['asks'] and out['bids'][0]['price']>out['asks'][0]['price']:return None
    for src,dst in (('buy_quantity','totalBuyQty'),('sell_quantity','totalSellQty')):
        try:
            v=float(raw[src])
            if math.isfinite(v) and v>=0 and v.is_integer():out[dst]=int(v)
        except (ValueError,TypeError,KeyError,OverflowError):pass
    return out

def book_stamp(book):
    return min(book.get('bidTime',0),book.get('askTime',0)) if book else 0

def book_complete(book):
    return isinstance(book,dict) and isinstance(book.get('bids'),list) and isinstance(book.get('asks'),list)

def book_coherent(book):
    if not book_complete(book):return False
    b,a=book['bids'],book['asks']
    return not (b and a and max(x['price'] for x in b)>min(x['price'] for x in a))

def book_signature(book):
    if not book_complete(book):return None
    return tuple(tuple((round(x['price'],4),x['quantity'],x.get('orders')) for x in sorted(book[side],key=lambda x:x['price'],reverse=side=='bids')[:5]) for side in ('bids','asks'))


def norm_index(name):
    n=re.sub(r'[^A-Z0-9]','',str(name).upper())
    aliases={'NIFTY':'NIFTY50','BANKNIFTY':'NIFTYBANK','FINNIFTY':'NIFTYFINANCIALSERVICES','NIFTYFINSERVICE':'NIFTYFINANCIALSERVICES','NIFTYFINSERVICES':'NIFTYFINANCIALSERVICES','NIFTYFINANCIALSERVICESINDEX':'NIFTYFINANCIALSERVICES','NIFTYHEALTHCARE':'NIFTYHEALTHCAREINDEX','NIFTYCONSUMERDURABLE':'NIFTYCONSUMERDURABLES','NIFTYMIDSMALLITTELECOM':'NIFTYMIDSMALLITTELECOM'}
    return aliases.get(n,n)

INDEX_NAMES={norm_index(n):n for n in BENCHMARKS+[x[1] for x in SECTORS]}

def read_master(text):
    result={}
    for r in csv.DictReader(io.StringIO(text)):
        e=(r.get('SEM_EXM_EXCH_ID') or r.get('EXCH_ID') or '').strip(); segment=(r.get('SEM_SEGMENT') or r.get('SEGMENT') or '').strip(); inst=(r.get('SEM_INSTRUMENT_NAME') or r.get('INSTRUMENT') or '').strip(); sym=(r.get('SEM_TRADING_SYMBOL') or r.get('SYMBOL_NAME') or r.get('SEM_CUSTOM_SYMBOL') or '').strip(); series=(r.get('SEM_SERIES') or r.get('SERIES') or '').strip()
        if e=='NSE' and (segment=='I' or inst=='INDEX'):
            names=[sym,r.get('SEM_CUSTOM_SYMBOL'),r.get('SM_SYMBOL_NAME'),r.get('DISPLAY_NAME'),r.get('SYMBOL_NAME')]
            label=next((INDEX_NAMES[norm_index(n)] for n in names if norm_index(n) in INDEX_NAMES),None)
            if label:
                try:sid=int(r.get('SEM_SMST_SECURITY_ID') or r.get('SECURITY_ID') or '')
                except (KeyError,ValueError):continue
                result[('IDX_I',sid)]=dict(id=f'D:IDX_I:{sid}',symbol=label,securityId=sid,exchangeSegment='IDX_I',equity=False)
            continue
        if e not in ('NSE','BSE') or segment!='E' or inst!='EQUITY' or not sym or sym.endswith('-RE'):continue
        if e=='NSE' and series and series not in ('EQ','BE','BZ','SM','ST','RR'):continue
        try:sid=int(r.get('SEM_SMST_SECURITY_ID') or r.get('SECURITY_ID') or '')
        except (KeyError,ValueError):continue
        seg=e+'_EQ'; result[(seg,sid)]=dict(id=f'D:{seg}:{sid}',securityId=sid,exchangeSegment=seg,venue=e[0],symbol=sym,name=r.get('SM_SYMBOL_NAME') or r.get('SEM_CUSTOM_SYMBOL') or sym,equity=True,series=series,isin=valid_isin(r.get('ISIN') or r.get('ISIN_CODE') or r.get('SEM_ISIN')),url='https://www.nseindia.com/get-quotes/equity?symbol='+quote(sym,safe='') if e=='NSE' else f'https://www.bseindia.com/stock-share-price/stock/{quote(sym,safe="")}/{sid}/')
    return result

def load_master():
    path=Path(os.getenv('DHAN_MASTER_CSV',str(ROOT/'data_cache'/'dhan_master.csv')))
    if not path.exists() or (not os.getenv('DHAN_MASTER_CSV') and time.time()-path.stat().st_mtime>86400):
        try:
            with urlopen(MASTER,timeout=30,context=tls()) as r: raw=r.read(150_000_000)
            parsed=read_master(raw.decode('utf-8-sig'))
            if not parsed:raise ValueError('Empty equity master')
            path.parent.mkdir(parents=True,exist_ok=True); path.write_bytes(raw); return parsed
        except Exception:
            if not path.exists():raise
    parsed=read_master(path.read_text(encoding='utf-8-sig'))
    if not parsed:raise ValueError('Empty equity master')
    return parsed

def enrich_isins(master, token, client):
    """Fill missing NSE identities from Dhan's detailed instrument master."""
    path = ROOT / 'data_cache' / 'dhan_identity_NSE_EQ.csv'
    try:
        if not path.exists() or time.time() - path.stat().st_mtime > 86400:
            req = Request('https://api.dhan.co/v2/instrument/NSE_EQ',
                          headers={'access-token': token, 'client-id': client})
            with urlopen(req, timeout=8, context=tls()) as response:
                raw = response.read(30_000_000)
            text = raw.decode('utf-8-sig')
            columns = csv.DictReader(io.StringIO(text)).fieldnames or []
            if not {'SECURITY_ID', 'ISIN'}.issubset(columns):
                raise ValueError('Missing identity columns in Dhan NSE instrument master')
            path.parent.mkdir(parents=True, exist_ok=True)
            temporary = path.with_suffix('.tmp')
            temporary.write_bytes(raw)
            temporary.replace(path)
        else:
            text = path.read_text(encoding='utf-8-sig')
    except (OSError, HTTPReadError, ValueError):
        try:
            text = path.read_text(encoding='utf-8-sig')
        except (OSError, ValueError):
            return

    for row in csv.DictReader(io.StringIO(text)):
        isin = valid_isin(row.get('ISIN'))
        try:
            key = ('NSE_EQ', int(row.get('SECURITY_ID') or ''))
        except ValueError:
            continue
        if isin and key in master and not master[key].get('isin'):
            master[key]['isin'] = isin

def subscribe(ws,keys,code):
    for i in range(0,len(keys),100):
        part=keys[i:i+100];ws.send(json.dumps(dict(RequestCode=code,InstrumentCount=len(part),InstrumentList=[dict(ExchangeSegment=s,SecurityId=str(k)) for s,k in part])))

class Live:
    def __init__(self):
        self.token=os.getenv('DHAN_ACCESS_TOKEN','');self.client=os.getenv('DHAN_CLIENT_ID','');self.stop=threading.Event();self.lock=threading.RLock();self.master={};self.quotes={};self.hist=defaultdict(lambda:deque(maxlen=150));self.books={};self.wanted={};self.depth_status='Connecting to market depth';self.depth_connected=False;self.depth_active=set();self.prewarm=[];self.depth_packets=0;self.full_depth_packets=0;self.error=None;self.connections=0;self.received=0;self.last_received=None;self.lags=deque(maxlen=1000);self.data=None;self.history_cache={};self.history_lock=threading.Lock();self.started=time.monotonic();self.day=None;self.rev=0;self.last_published_packets=-1;self.packet_revision=0;self.publish_ms=None;self.socket_errors={};self.subscribed=0;self.expected_sockets=0;self.last_stock_received=None;self.stock_packets=0;self.index_packets=0;self.last_index_received=None;self.subscribed_keys=set();self.prev_close_days={};self.stage='Not started';self.previous_close_packets=0;self.packet_codes=defaultdict(int);self.invalid_frames=0;self.quote_close_candidates=0;self.quote_close_used=0
        self.quick_books={};self.depth_sort='pct';self.depth_wake=threading.Event();self.master_isins=0;self.nse_full_packets=0
        self.universe_id=None;self.member_count=0;self.membership_info={};self.unmatched_symbols=[];self.cache_path=ROOT/'data_cache'/'dhan_nifty500_last_session.json';self.cached=None;self.cache_write_lock=threading.Lock();self.cache_error=None;self.bootstrap_status='Not requested';self.bootstrap_rows=0;self.cache_started=False;self.cached_rows={}
        self.constituents = []
        self.forming_candles = {}
        self.quote_arrivals={};self.quote_checks={};self.quote_attempts={};self.focused={};self.recovery_wake=threading.Event();self.rest_lock=threading.Lock();self.rest_next=0;self.recovery_status='Not requested';self.recovery_updates=0;self.recovery_checks=0
        self.rest_books={};self.book_attempts={};self.book_resub_attempts={};self.book_recovery_checks=0;self.book_resubscriptions=0
        self.history_slots=threading.BoundedSemaphore(3);self.history_rate_lock=threading.Lock();self.history_next=0
        self.history_pending = {}
        self.chart_history_cache = {}
        self.adr_day = None
        self.adr_cache = {}
        self.historical_closes = {}
        self.company_info_lock = threading.Lock()
        self.company_info_cache = {}
        self.company_info_pending = {}
        self.publish_wake = threading.Event()
        self.publish_interval = broadcast_interval()
        self.nse_feed_mode = 'full' if os.getenv('DHAN_NSE_FEED_MODE', '').strip().lower() == 'full' else 'quote'
        self.depth_prewarm_per_side = max(0, min(18, int(os.getenv('DHAN_DEPTH_PREWARM_PER_SIDE', '0'))))
        self.latest_equity_trade = 0
        self.on_publish = None
        self.stock_listeners = defaultdict(set)
        self.analytics_cache = {}
        self.mini_history_cache = {}
        self.history_snapshots = {}
        key = os.getenv('PROFNITT_API_KEY', '').strip()
        token_url = os.getenv('PROFNITT_TOKEN_URL', '').strip() or DEFAULT_TOKEN_URL
        self.token_service = ProfnittTokens(key, token_url) if key else None

    def credentials(self):
        # Once managed credentials have arrived, avoid switching to an older manual token.
        if self.token_service and self.token_service.active is not None:
            return self.token_service.current()
        if self.token and self.client and self.token != 'your_access_token' and self.client != 'your_client_id':
            return Credentials(self.client, self.token)
        return None

    def require_credentials(self):
        credentials = self.credentials()
        if credentials is None:
            raise OSError('Dhan credentials unavailable')
        return credentials

    def dhan_call(self, request):
        credentials = self.require_credentials()
        try:
            return request(credentials)
        except HTTPError as exc:
            if self.token_service and dhan_auth_error(exc):
                self.token_service.refresh(rejected=credentials)
                updated = self.credentials()
                if updated and updated != credentials:
                    exc.close()
                    return request(updated)
            raise

    def mark_quote_changed(self, key=None):
        # Called with the feed lock held.
        self.packet_revision += 1
        self.publish_wake.set()
        for notify in self.stock_listeners.get(key, ()):
            notify()
    def restore_cache(self):
        with self.lock:
            self.cached=read_snapshot(self.cache_path);self.cache_started=True
            if self.cached and self.universe_id is not None:
                cached_data = self.cached['data']
                cached_rows = cached_data.get('advances', []) + cached_data.get('declines', [])
                cached_rows += [row for row in cached_data.get('otherStocks', []) if row.get('tradeTime')]
                if self.cached.get('universeId')!=self.universe_id or any((r.get('exchangeSegment'),r.get('securityId')) not in self.master for r in cached_rows):self.cached=None
            if self.cached:
                data=self.cached['data'];rows=unique_rows(data.get('advances',[])+data.get('declines',[]))
                data['advances']=[r for r in rows if r['pct']>0];data['declines']=[r for r in rows if r['pct']<0]
                data['otherStocks'] = self.other_stocks(data.get('otherStocks', []), {row['id'] for row in rows})
                self.adr_day = datetime.fromisoformat(data['stockTimestamp']).astimezone(IST).date()
                self.adr_cache = {}
                self.historical_closes = {}
                sectors_by_id = {stock['id']: stock['sector'] for stock in self.constituents if stock.get('sector')}
                for row in rows + data['otherStocks']:
                    if row['id'] in sectors_by_id:
                        row['sector'] = sectors_by_id[row['id']]
                    if row.get('adr20Fallback') is False and positive(row.get('adr20')):
                        self.adr_cache[row['exchangeSegment'], row['securityId']] = (row['adr20'], row['adr20Sessions'])
                    elif 'displacement' not in row:
                        row.update(displacement_fields(row.get('price'), row.get('open')))
                    if row.get('previousCloseSource') == 'historicalClose' and positive(row.get('previousClose')):
                        self.historical_closes[row['exchangeSegment'], row['securityId']] = row['previousClose']
                if not data.get('uniqueBreadth'):data['legacyBreadth']=True
            self.index_cache()
    def index_cache(self):
        data=(self.cached or {}).get('data',{})
        rows = data.get('advances', []) + data.get('declines', [])
        rows += [row for row in data.get('otherStocks', []) if row.get('tradeTime')]
        self.cached_rows = {(row['exchangeSegment'], row['securityId']): row for row in rows}

    def other_stocks(self, quotes, movers):
        # Keep one lightweight row per remaining constituent. Histories stay with mover cards.
        fields = {
            'id', 'symbol', 'name', 'sector', 'exchangeSegment', 'securityId', 'isin', 'url',
            'price', 'pct', 'open', 'high', 'low', 'previousClose', 'previousCloseSource', 'change', 'timestamp',
            'tradeTime', 'priceSource', 'volume', 'volumeText', 'value', 'valueText',
            'momentum', 'momentumSeconds', 'history',
            'fromOpen', 'adr20', 'adr20Sessions', 'adr20Fallback', 'displacement',
        }
        by_id = {stock['id']: stock for stock in self.constituents if stock['id'] not in movers}
        by_id.update((row['id'], row) for row in quotes if row['id'] not in movers)
        return [{key: value for key, value in by_id[stock_id].items() if key in fields} for stock_id in sorted(by_id)]
    def display(self):
        with self.lock:
            use=prefer_cache(self.data,self.cached)
            # During a live session use a newer rankable session rather than hiding its movers.
            if use and session_open() and self.data and self.data['breadth']['Total'] and self.data.get('stockTimestamp','')[:10]==datetime.now(IST).date().isoformat():use=False
            return (self.cached['data'] if use else self.data),use
    def persist(self):
        with self.cache_write_lock:
            with self.lock:
                data=self.data
                if not data or not data['breadth']['Total'] or prefer_cache(data,self.cached):return
                rows=data['advances']+data['declines'];keys={(r['exchangeSegment'],r['securityId']) for r in rows}
                old_books=(self.cached or {}).get('books',{})
                books={f'{k[0]}:{k[1]}':old_books[f'{k[0]}:{k[1]}'] for k in keys if f'{k[0]}:{k[1]}' in old_books}
                for k in keys:
                    candidates=[v for v in (self.quick_books.get(k),self.books.get(k),self.rest_books.get(k),books.get(f'{k[0]}:{k[1]}')) if book_coherent(v) and (v['bids'] or v['asks'])]
                    if candidates:
                        v=max(candidates,key=book_stamp)
                        books[f'{k[0]}:{k[1]}']={**v,**self.book_totals(v), 'disconnected':True}
                obj=dict(version=1,source='DhanHQ',data=data,books=books,universeId=self.universe_id)
            try:
                write_snapshot(self.cache_path,obj)
                with self.lock:self.cached=obj;self.index_cache();self.cache_error=None
            except (OSError,ValueError) as e:self.cache_error=type(e).__name__
    def cache_loop(self):
        while not self.stop.wait(10):self.persist()
    def bootstrap(self,keys):
        # One finite sweep; WebSockets remain the live source. REST rate <=1/sec.
        day=last_session_day();self.bootstrap_status='Loading the last quote snapshot';staged={};errors=0
        for i in range(0,len(keys),1000):
            if self.stop.is_set():return
            batch=keys[i:i+1000]
            try:
                body=self.rest_quotes(batch)
                now=time.time()
                for seg,sid in batch:
                    raw=body.get(seg,{}).get(str(sid),{})
                    q=snapshot_quote(raw,day,now)
                    if q:staged[(seg,sid)]=q
            except Exception as e:
                errors+=1;self.bootstrap_status=safe_error('Quote snapshot',e)
        if self.stop.is_set():return
        # Fill small gaps in an otherwise usable after-hours snapshot from Dhan daily bars.
        missing = [key for key in keys if key[0] == 'NSE_EQ' and key not in staged]
        if day and staged and 0 < len(missing) <= 5 and not session_open():
            for segment, sid in missing:
                if self.stop.is_set() or session_open():
                    break
                bar = self.completed_daily_close(segment, sid, day)
                if bar is not None and not session_open():
                    staged[(segment, sid)] = bar
        if self.stop.is_set():return
        with self.lock:
            if staged and (self.day is None or self.day<=day):
                if self.day!=day:
                    self.day=day;self.hist.clear();self.quotes={}
                for key,q in staged.items():
                    old=self.quotes.get(key,{})
                    if old.get('tradeTime',0)>=q['tradeTime']:
                        if not old.get('previousClose'):old.update(previousClose=q['previousClose'],previousCloseSource=q['previousCloseSource'])
                        self.quotes[key]=old
                    else:
                        self.quotes[key]={**q,**({k:old[k] for k in ('previousClose','previousCloseSource') if k in old} if old.get('previousClose') else {})}
                    self.prev_close_days[key]=day
                    h=self.hist[key];actual=self.quotes[key]
                    if not h and actual.get('priceSource') != 'dailyClose':h.append(dict(t=datetime.fromtimestamp(actual['tradeTime'],IST).isoformat(),price=actual['price'],volume=actual.get('volume')))
                self.mark_quote_changed()
            self.bootstrap_rows=len(staged);self.bootstrap_status=f'Quote snapshot: {len(staged)} instruments; {errors} failed batches'

    def completed_daily_close(self, segment, sid, day):
        prior_day = last_session_day(datetime.combine(day, clock_time.min, IST) - timedelta(seconds=1))
        if prior_day is None:
            return None
        try:
            bars = self.history_request('historical', dict(
                securityId=str(sid), exchangeSegment=segment, instrument='EQUITY', expiryCode=0, oi=False,
                fromDate=str(prior_day), toDate=str(day + timedelta(days=1)),
            ))
            closes = {}
            opens = bars.get('open') or []
            for index, (timestamp, price) in enumerate(zip(bars['timestamp'], bars['close'])):
                if not isinstance(price, (float, int)) or not math.isfinite(price) or price <= 0:
                    continue
                session_date = datetime.fromtimestamp(timestamp, IST).date()
                opened = opens[index] if index < len(opens) else None
                closes[session_date] = (int(timestamp), price, opened)
            if day not in closes or prior_day not in closes:
                return None
            # Dhan timestamps daily bars at the start of the date, not at the last trade.
            timestamp, price, opened = closes[day]
            result = dict(price=price, tradeTime=timestamp, priceSource='dailyClose',
                          previousClose=closes[prior_day][1], previousCloseSource='dailyClose')
            if positive(opened):
                result['open'] = opened
            return result
        except (KeyError, TypeError, ValueError, OSError, HTTPReadError, OverflowError):
            return None
    def rest_quotes(self,keys):
        """Shared one-request/sec budget for all Dhan quote snapshots."""
        groups=defaultdict(list)
        for seg,sid in keys:groups[seg].append(sid)
        def request(credentials):
            with self.rest_lock:
                if self.stop.wait(max(0,self.rest_next-time.monotonic())):return None
                self.rest_next=time.monotonic()+1.10
                return dhan_json(credentials, 'https://api.dhan.co/v2/marketfeed/quote', groups, 5)
        body = self.dhan_call(request)
        if body is None:return {}
        if body.get('status')!='success':raise ValueError('Quote snapshot unavailable')
        return body.get('data',{})

    def focus_stock(self,key):
        with self.lock:
            if self.universe_id is not None and key not in self.master:return
            if key not in self.focused:self.recovery_wake.set()
            self.focused[key]=time.monotonic()

    def recovery_targets(self):
        now=time.time();mono=time.monotonic()
        with self.lock:
            self.focused={k:v for k,v in self.focused.items() if mono-v<15}
            if self.universe_id is not None and (
                not self.connections or now - (self.last_stock_received or 0) > 15
            ):
                # All 500 equities and the matched indices fit in one REST snapshot.
                return [
                    key for key in sorted(self.subscribed_keys)
                    if key[0] in ('IDX_I', 'NSE_EQ')
                    and mono - self.quote_attempts.get(key, -math.inf) >= SNAPSHOT_RECOVERY_SECONDS
                ]
            data,_=self.display();data=data or {}
            rows=data.get('advances',[])+data.get('declines',[])
            # Focused stocks go first, independently of their last trade time.
            keys=list(self.focused)+[(r['exchangeSegment'],r['securityId']) for r in rows]
            if self.universe_id is not None:
                # Retry incomplete startup coverage even when a stock is not ranked yet.
                keys.extend(k for k in self.subscribed_keys if k[0]=='NSE_EQ' and not (self.quotes.get(k,{}).get('price') and self.quotes.get(k,{}).get('previousClose')))
            targets=[]
            for k in dict.fromkeys(keys):
                if k not in self.subscribed_keys or k[0] not in ('NSE_EQ','BSE_EQ'):continue
                q=self.quotes.get(k,{})
                trade_due=(not q.get('previousClose') or now-q.get('tradeTime',0)>15) and mono-self.quote_attempts.get(k,-1e9)>=10
                books=(self.books.get(k),self.quick_books.get(k),self.rest_books.get(k))
                best=max((book_stamp(b) for b in books if book_coherent(b) and not b.get('disconnected')),default=0)
                depth_due=k in self.focused and now-best>=8 and mono-self.book_attempts.get(k,-1e9)>=8
                if trade_due or depth_due:targets.append(k)
            return targets[:1000]

    def recover_book(self,key,raw,started,now):
        depth=rest_depth(raw)
        if depth is None:return
        with self.lock:
            streamed=(self.books.get(key),self.quick_books.get(key))
            prior=self.rest_books.get(key)
            # A request may race a newer socket packet. Never let REST supersede it.
            if max(map(book_stamp, (*streamed, prior)))>started:return
            previous=max((b for b in (*streamed,prior) if book_coherent(b)),key=book_stamp,default=None)
            unchanged=book_signature(previous)==book_signature(depth)
            self.rest_books[key]={**depth,'bidTime':now,'askTime':now,'levels':5,'source':'rest','unchanged':unchanged,'disconnected':False}
            self.book_recovery_checks+=1

    def depth_resubscribe_due(self,keys):
        """Retry focused five-level books at most once per minute on their own socket."""
        if not session_open():return []
        now=time.time();mono=time.monotonic();out=[]
        with self.lock:
            for k in keys:
                if mono-self.focused.get(k,-1e9)>=15:continue
                b=self.books.get(k)
                if mono-self.book_resub_attempts.get(k,-1e9)<60:continue
                if book_coherent(b) and not b.get('disconnected') and now-book_stamp(b)<30:continue
                self.book_resub_attempts[k]=mono;out.append(k)
            self.book_resubscriptions+=len(out)
        return out

    def recover_quotes(self,keys):
        if not keys:return
        with self.lock:
            for k in keys:self.quote_attempts[k]=self.book_attempts[k]=time.monotonic()
        try:
            started=time.time();data=self.rest_quotes(keys);now=time.time();day=datetime.fromtimestamp(now,IST).date()
            for key in keys:
                raw=data.get(key[0],{}).get(str(key[1]),{})
                if key[0] != 'IDX_I':
                    self.recover_book(key,raw,started,now)
                q=snapshot_quote(raw,day,now)
                if not q:continue
                with self.lock:
                    old=self.quotes.get(key,{})
                    if self.day is not None and self.day>day:continue
                    if q['tradeTime']<old.get('tradeTime',0):continue
                    self.quote_checks[key]=now;self.recovery_checks+=1
                    # Do not let a REST snapshot overwrite a newer/equal live trade.
                    if q['tradeTime']==old.get('tradeTime',0):
                        if not old.get('previousClose') or old.get('previousCloseSource') == 'dailyClose':
                            old.update(previousClose=q['previousClose'],previousCloseSource='restNetChange');self.prev_close_days[key]=day;self.mark_quote_changed(key)
                        continue
                    if self.day!=day:
                        self.day=day;self.hist.clear();self.quotes={k:{'previousClose':v['previousClose'],'previousCloseSource':v.get('previousCloseSource','code6')} for k,v in self.quotes.items() if 'previousClose' in v and self.prev_close_days.get(k)==day};old=self.quotes.get(key,{})
                    if old.get('previousClose') and old.get('previousCloseSource') != 'dailyClose' and self.prev_close_days.get(key)==day:
                        q.update(previousClose=old['previousClose'],previousCloseSource=old.get('previousCloseSource','code6'))
                    old.pop('priceSource', None)
                    q['quoteReceivedAt'] = round(now * 1000)
                    self.quotes[key]={**old,**q};self.prev_close_days[key]=day
                    h=self.hist[key];point=dict(t=datetime.fromtimestamp(q['tradeTime'],IST).isoformat(),price=q['price'],volume=q.get('volume'))
                    if not h or h[-1]['t']<point['t']:h.append(point)
                    self.mark_quote_changed(key);self.recovery_updates+=1
            self.recovery_status='Quote check completed'
        except Exception as e:self.recovery_status=safe_error('Quote check',e)

    def recovery_loop(self):
        while not self.stop.is_set():
            if session_open():self.recover_quotes(self.recovery_targets())
            self.recovery_wake.wait(1);self.recovery_wake.clear()

    def stock_status(self,key,row):
        if not session_open():return 'closed'
        if not row or not row.get('tradeTime'):return 'stale'
        if row.get('priceSource') == 'dailyClose':return 'stale'
        now=time.time()
        with self.lock:
            # A recent verified snapshot is not a recent trade. Keep both facts separate.
            contact=max(self.quote_arrivals.get(key,0),self.quote_checks.get(key,0))
            if now-row['tradeTime']<=60:return 'connected' if now-contact<=20 else 'stale'
            return 'quiet' if now-contact<=20 else 'stale'

    def url(self,depth=False,credentials=None):
        credentials = credentials or self.require_credentials()
        base='wss://depth-api-feed.dhan.co/twentydepth' if depth else 'wss://api-feed.dhan.co';params=dict(token=credentials.token,clientId=credentials.client,authType=2)
        if not depth:params['version']=2
        return base+'?'+urlencode(params)
    def connect(self,depth=False,credentials=None):
        import websocket
        ws=websocket.create_connection(self.url(depth, credentials),timeout=10,sslopt={'context':tls()},enable_multithread=True)
        ws.settimeout(.1 if depth else 2)
        return ws
    def start(self):
        if self.token_service:
            threading.Thread(target=self.token_service.run, args=(self.stop,), daemon=True).start()
        elif self.credentials() is None:
            self.stage = 'Credentials missing'
            self.error = 'Market data credentials are missing'
            return
        self.stage='Loading the instrument directory'
        threading.Thread(target=self.run,daemon=True).start()
    def run(self):
        while self.credentials() is None:
            self.stage = 'Waiting for market data credentials'
            if self.stop.wait(.5):return
        # Resolve the official membership before opening any market subscriptions.
        while not self.stop.is_set():
            try:
                self.stage='Loading Nifty 500 constituents'
                sectors = {}
                members,info=load_constituents(ROOT,tls(),sectors=sectors);self.member_count=len(members);self.membership_info=info
                self.stage='Matching Nifty 500 instruments'
                master = load_master()
                eligible, unmatched = restrict_master(master, members)
                credentials = self.credentials()
                if unmatched and credentials:
                    enrich_isins(master, credentials.token, credentials.client)
                    eligible, unmatched = restrict_master(master, members)
                listings = {(row['symbol'].strip().upper(), row['series']): row
                            for (segment, _), row in eligible.items() if segment == 'NSE_EQ'}
                directory = []
                for (symbol, series), isin in sorted(members.items()):
                    listing = listings.get((symbol, series)) or {
                        'id': f'NSE:{symbol}:{series}', 'symbol': symbol, 'series': series, 'isin': isin,
                        'url': 'https://www.nseindia.com/get-quotes/equity?symbol=' + quote(symbol, safe=''),
                    }
                    if sector := sectors.get(isin):
                        listing['sector'] = sector
                    directory.append(listing)
                with self.lock:
                    self.master = eligible
                    self.unmatched_symbols = unmatched
                    self.constituents = directory
                if not any(k[0]=='NSE_EQ' for k in self.master):raise ValueError('No Nifty 500 instruments matched the feed')
                self.universe_id=fingerprint(members);self.error=None;break
            except Exception as e:
                self.error='Nifty 500 setup failed: '+(str(e) if isinstance(e,ValueError) else type(e).__name__);self.stop.wait(15)
        if self.stop.is_set():return
        self.master_isins=sum(bool(m.get('isin')) for m in self.master.values())
        self.restore_cache()
        self.stage='Subscribing to Nifty 500 stocks and indices'
        # ~500 equities plus benchmark/sector indices fit in one quote socket.
        keys=sorted(self.master,key=lambda k:(k[0]!='IDX_I',k[1]));self.subscribed=len(keys);self.subscribed_keys=set(keys);self.expected_sockets=1
        threading.Thread(target=self.quote_loop,args=(keys,0),daemon=True).start()
        threading.Thread(target=self.depth_loop,daemon=True).start()
        threading.Thread(target=self.publish_loop,daemon=True).start()
        threading.Thread(target=self.cache_loop,daemon=True).start()
        threading.Thread(target=self.adr_loop, daemon=True).start()
        # Seed equities and indices in a single rate-limited REST quote request.
        # Keep WebSocket ingestion running during bootstrap; recovery protects newer ticks.
        def seed_then_recover():
            if session_open():
                self.recover_quotes(keys)
            else:
                self.bootstrap(keys)
                while self.token_service and not self.bootstrap_rows and not self.stop.wait(15) and not session_open():
                    self.bootstrap(keys)
            self.recovery_loop()
        threading.Thread(target=seed_then_recover,daemon=True).start()
    def quote_loop(self,keys,slot=0):
        import websocket
        backoff=2;keys_set=set(keys)
        while not self.stop.is_set():
            ws=None; connected=False
            credentials = None
            rejected = False
            try:
                credentials = self.require_credentials()
                ws=self.connect(credentials=credentials)
                subscribe(ws,[k for k in keys if k[0]=='NSE_EQ'],21 if self.nse_feed_mode == 'full' else 17)
                subscribe(ws,[k for k in keys if k[0]=='BSE_EQ'],21)
                subscribe(ws,[k for k in keys if k[0]=='IDX_I'],15)
                with self.lock:
                    self.connections+=1;self.socket_errors.pop(slot,None)
                connected=True;last=time.monotonic()
                while not self.stop.is_set() and (not self.token_service or self.credentials() == credentials):
                    try: opcode,raw=ws.recv_data(control_frame=True)
                    except websocket.WebSocketTimeoutException:
                        if time.monotonic()-last>45:raise RuntimeError('No WebSocket frames for 45s')
                        continue
                    last=time.monotonic()
                    if opcode==websocket.ABNF.OPCODE_CLOSE:raise RuntimeError('Feed closed')
                    if opcode!=websocket.ABNF.OPCODE_BINARY:continue
                    try:
                        for code,result in quote_frames(raw):
                            with self.lock:self.packet_codes[code]+=1
                            if not result:continue
                            if isinstance(result,dict):raise FeedDisconnect(result['disconnect'])
                            key,fields=result
                            if key not in keys_set:continue
                            self.ingest(key,fields);backoff=2
                    except ValueError:
                        with self.lock:self.invalid_frames+=1
            except Exception as e:
                # Never log URLs or authentication headers.
                with self.lock:self.socket_errors[slot]=safe_error('Quote feed',e)
                rejected = self.token_service is not None and dhan_auth_error(e)
            finally:
                if connected:
                    with self.lock:
                        self.connections-=1
                        for k in keys_set:
                            self.forming_candles.pop(k, None)
                            if k[0]=='BSE_EQ' and k in self.books:self.books[k]['disconnected']=True
                            if k in self.quick_books:self.quick_books[k]['disconnected']=True
                if ws:
                    try:ws.close()
                    except Exception:pass
            if rejected:
                self.token_service.refresh(rejected=credentials)
            if self.token_service and (updated := self.credentials()) and updated != credentials:
                backoff = 2
                continue
            self.stop.wait(backoff);backoff=min(60,backoff*2)
    def ingest(self,key,fields):
        now=time.time()
        with self.lock:
            if self.universe_id is not None and key not in self.master:return
            # Depth is an order-book update, even if the last trade has not changed.
            fields=dict(fields);depth=fields.pop('depth5',None)
            if depth is not None and key[0] in ('NSE_EQ','BSE_EQ'):
                target=self.books if key[0]=='BSE_EQ' else self.quick_books
                target[key]={**depth,'bidTime':now,'askTime':now,'disconnected':False,'levels':5,'source':'websocket'}
                if key[0]=='BSE_EQ':self.full_depth_packets+=1
                else:self.nse_full_packets+=1
            q=self.quotes.setdefault(key,{})
            if 'previousClose' in fields and (not math.isfinite(fields['previousClose']) or fields['previousClose']<=0):return
            if 'previousClose' in fields:
                self.prev_close_days[key]=datetime.fromtimestamp(now,IST).date();self.previous_close_packets+=1
                fields={**fields,'previousCloseSource':'code6'}
            source_changed = False
            if 'price' in fields:
                p=fields['price'];t=fields['tradeTime']
                previous_trade = q.get('tradeTime', 0)
                volume = fields.get('volume')
                if not math.isfinite(p) or p<=0 or not t or t>now+60:return
                if key[0] in ('NSE_EQ', 'BSE_EQ'):
                    # Measure the socket even when REST has already supplied a newer price.
                    self.last_stock_received = now
                    self.latest_equity_trade = max(t, self.latest_equity_trade)
                if t<previous_trade:return
                # Quote and Full packets report cumulative session volume. A lower value in the
                # same exchange second is older, including after REST recovery.
                if t == previous_trade and volume is not None and volume < (q.get('volume') or 0):return
                # Trade timestamp is per broker packet; record arrival separately.
                traded = datetime.fromtimestamp(t, IST)
                day = traded.date()
                if self.day is None:self.day=day
                elif day>self.day:
                    self.day=day;self.hist.clear();self.quotes={k:{'previousClose':v['previousClose'],'previousCloseSource':v.get('previousCloseSource','code6')} for k,v in self.quotes.items() if 'previousClose' in v and self.prev_close_days.get(k)==day};q=self.quotes.setdefault(key,{})
                    self.forming_candles.clear()
                if day!=self.day:return
                new_price = t != q.get('tradeTime') or p != q.get('price')
                new_trade = new_price or fields.get('volume', q.get('volume')) != q.get('volume')
                if new_price:
                    fields['quoteReceivedAt'] = round(now * 1000)
                if new_trade and key[0] in ('NSE_EQ', 'BSE_EQ') and -2 <= now-t <= 60:
                    minute = int(t) // 60
                    candle = self.forming_candles.get(key)
                    if candle and candle[0] == minute:
                        _, opened, high, low, _ = candle
                        self.forming_candles[key] = (minute, opened, max(high, p), min(low, p), p)
                    elif session_open(traded):
                        self.forming_candles[key] = (minute, p, p, p, p)
                source_changed = q.pop('priceSource', None) is not None
                if not q.get('previousClose') and self.cached:
                    cached_data=self.cached['data']
                    if cached_data['stockTimestamp'][:10]==str(day):
                        # Small ranked cache; index-only or after-hours packets cannot reset this baseline.
                        cached_row=self.cached_rows.get(key)
                        if cached_row and cached_row.get('previousClose'):
                            q.update(previousClose=cached_row['previousClose'],previousCloseSource=cached_row.get('previousCloseSource','cached'));self.prev_close_days[key]=day
                candidate=intraday_quote_close(fields,now)
                if candidate is not None:
                    self.quote_close_candidates+=1
                    if not q.get('previousClose'):
                        fields={**fields,'previousClose':candidate,'previousCloseSource':'intradayQuoteClose'}
                        self.prev_close_days[key]=day;self.quote_close_used+=1
                self.quote_arrivals[key]=now
                self.received+=1;self.last_received=now;self.stage='Receiving market data'
                if key[0]=='IDX_I':self.index_packets+=1;self.last_index_received=now
                else:self.stock_packets+=1
                if new_trade:
                    lag=now-t
                    if key[0] != 'IDX_I' and 0<=lag<86400:self.lags.append(lag*1000)
                    h=self.hist[key];point=dict(t=traded.isoformat(),price=p,volume=fields.get('volume',q.get('volume')))
                    if h and int(epoch(h[-1]['t']))//10==t//10:
                        if h[-1] != point:
                            h[-1] = point
                    elif not h or h[-1]['t']<point['t']:h.append(point)
            changes = {k:v for k,v in fields.items()
                       if (not isinstance(v,float) or math.isfinite(v)) and q.get(k) != v}
            if changes or source_changed:
                q.update(changes)
                self.mark_quote_changed(key)
    def publish_loop(self):
        # Wake on quote changes and coalesce bursts at a bounded cadence.
        next_run = 0
        while not self.stop.is_set():
            self.publish_wake.wait()
            self.publish_wake.clear()
            if self.stop.wait(max(0, next_run-time.monotonic())):
                break
            with self.lock:
                revision = self.packet_revision
            if revision == self.last_published_packets:
                continue
            start = time.monotonic()
            try:
                self.publish()
                self.last_published_packets = revision
            except Exception as e:
                with self.lock:
                    self.error = 'Analytics failed: ' + type(e).__name__
            finally:
                finished = time.monotonic()
                spent = finished - start
                self.publish_ms = round(spent * 1000, 1)
                # On a slow host, continuous ranking can starve packet ingestion.
                next_run = max(start + self.publish_interval, finished + 2 * spent)
    def publish(self):
        with self.lock:
            quotes={k:v.copy() for k,v in self.quotes.items()}
            histories = {}
            for key, history in self.hist.items():
                if not history:
                    continue
                previous = self.history_snapshots.get(key)
                histories[key] = previous if previous and previous[-1] is history[-1] else list(history)
            master=self.master;day=self.day
            adr = self.adr_cache.copy() if self.adr_day == day else {}
            historical_closes = self.historical_closes.copy() if self.adr_day == day else {}
            close_days = self.prev_close_days.copy()
        market_open = session_open()
        quote_session_open = market_open and day == datetime.now(IST).date()
        if market_open:
            quotes = {key: q for key, q in quotes.items() if q.get('priceSource') != 'dailyClose'}
        if not quotes:return
        rows=[];without_close=[];latest=max((q.get('tradeTime',0) for q in quotes.values()),default=0)
        if not latest:return
        timestamp=datetime.fromtimestamp(latest,IST).isoformat()
        counts=dict(Advances=0,Declines=0,Unchange=0,Total=0)
        for key,q in quotes.items():
            p=q.get('price');t=q.get('tradeTime')
            if not p or not t:continue
            if key[0]=='IDX_I' or key not in master:continue
            vol=q.get('volume');atp=q.get('atp');value=vol*atp if vol is not None and atp and atp>0 else None
            r={**master[key],**q,'value':value,'valueText':amount_text(value),'volumeText':amount_text(vol),'timestamp':datetime.fromtimestamp(t,IST).isoformat()}
            r.update(displacement_fields(p, q.get('open'), adr.get(key, (None, 0))))
            r.update(quote_change(q, historical_closes.get(key), market_open=quote_session_open,
                                  stale_code6=q.get('previousCloseSource') == 'code6' and close_days.get(key, day) != day))
            if r['pct'] is not None:
                rows.append(r)
            else:
                without_close.append(r)
        rows=unique_rows(rows)
        for r in rows:
            pct=r['pct'];counts['Total']+=1;counts['Advances' if pct>0 else 'Declines' if pct<0 else 'Unchange']+=1
        analytics_cache = {}
        for r in rows:
            key = (r['exchangeSegment'], r['securityId'])
            history = histories.get(key, [])
            end = history[-1] if history else None
            # Histories are append-only apart from replacing the latest bucket.
            inputs = (day, r['tradeTime'], r['price'], r.get('high'), r.get('low'),
                      (r['value'] or 0) >= MIN_TURNOVER, latest-r['tradeTime'] <= 180)
            cached = self.analytics_cache.get(key)
            if cached and cached[0] is end and cached[1] == inputs:
                analytics = cached[2]
            else:
                analytics = calculate(r, history, latest)
            analytics_cache[key] = (end, inputs, analytics)
            r.update(analytics)
        a=sorted((r for r in rows if r['pct']>0),key=lambda r:-r['pct']);d=sorted((r for r in rows if r['pct']<0),key=lambda r:r['pct']);keep={}
        for pool in (a,d):
            for metric in (lambda r:abs(r['pct']),lambda r:r.get('value') or 0,lambda r:r.get('volume') or 0,lambda r:abs(r['momentum']) if r['momentum'] is not None else -1,lambda r:r['surge'] if r['surge'] is not None else -1,lambda r:r['rangePosition'] if r['rangePosition'] is not None else -1,lambda r:1-r['rangePosition'] if r['rangePosition'] is not None else -1):
                for r in sorted(pool,key=lambda r:(-metric(r),r['symbol']))[:(18 if self.universe_id is not None else 24)]:keep[r['id']]=r
        for leaders in displacement_leaders(rows + without_close):
            keep.update((row['id'], row) for row in leaders)
        mini_history_cache = {}
        for r in keep.values():
            key = (r['exchangeSegment'], r['securityId'])
            history = histories.get(key, [])
            end = history[-1] if history else None
            cached = self.mini_history_cache.get(key)
            series = cached[2] if cached and cached[0] is end and cached[1] == day else thin(history, 40)
            mini_history_cache[key] = (end, day, series)
            r['history'] = series
        index_rows={}
        for k,m in master.items():
            if k[0]!='IDX_I':continue
            q=quotes.get(k,{});p=q.get('price');prev=q.get('previousClose')
            pct = percent_change(p, prev)
            index_rows[m['symbol']]=dict(index=m['symbol'],last=p,pct=round(pct,4) if pct is not None else None)
        sectors=[dict(name=name,icon=icon,**index_rows.get(index,dict(index=index,last=None,pct=None))) for name,index,icon in SECTORS]
        benchmarks=[index_rows.get(n,dict(index=n,last=None,pct=None)) for n in BENCHMARKS]
        equities = rows + without_close
        stock_latest=max((r['tradeTime'] for r in equities),default=0)
        daily_close_count = sum(row.get('priceSource') == 'dailyClose' for row in equities)
        movers = {r['id'] for r in a + d if r['id'] in keep}
        new_data=dict(universe='NIFTY 500' if self.universe_id is not None else None,constituentCount=self.member_count or None,timestamp=timestamp,stockTimestamp=datetime.fromtimestamp(stock_latest,IST).isoformat() if stock_latest else None,breadth=counts,dailyCloseCount=daily_close_count,uniqueBreadth=True,breadthCoverage=1,advances=[r for r in a if r['id'] in movers],declines=[r for r in d if r['id'] in movers],otherStocks=self.other_stocks(equities, movers),sectors=sectors,benchmarks=benchmarks)
        with self.lock:
            if self.day != day:
                return
            self.history_snapshots = histories
            self.analytics_cache = analytics_cache
            self.mini_history_cache = mini_history_cache
            self.data = new_data
            self.rev += 1
        notify = self.on_publish
        if notify:
            notify()
    def equity_trade_age_ms(self, now):
        return max(0, round((now - self.latest_equity_trade) * 1000)) if self.latest_equity_trade else None

    def status(self):
        credentials = self.credentials()
        expires = credentials.expires if credentials else None
        credential_source = 'profnitt' if expires else 'manual' if credentials else 'unavailable'
        with self.lock:
            l=sorted(self.lags);return dict(
                credentialSource=credential_source,
                tokenServiceStatus=self.token_service.status if self.token_service else 'Not configured',
                tokenExpiresAt=datetime.fromtimestamp(expires, IST).isoformat() if expires else None,
                adrSession=str(self.adr_day) if self.adr_day else None,
                adrStocksChecked=len(self.adr_cache),
                adrBaselinesAvailable=sum(positive(adr) for adr, _ in self.adr_cache.values()),
                orderBookLevels=5,nseFeedMode=self.nse_feed_mode,latestEquityTradeAgeMs=self.equity_trade_age_ms(time.time()),universe='NIFTY 500',constituentCount=self.member_count,matchedConstituents=sum(k[0]=='NSE_EQ' for k in self.master),unmatchedSymbols=self.unmatched_symbols,membership=self.membership_info,stage=self.stage,masterInstruments=len(self.master),masterWithISIN=self.master_isins,nseFullPackets=self.nse_full_packets,cachedQuickNseBooks=len(self.quick_books),previousClosePackets=self.previous_close_packets,packetCodes=dict(self.packet_codes),invalidFrames=self.invalid_frames,quoteCloseCandidates=self.quote_close_candidates,quoteCloseUsed=self.quote_close_used,stockCloseSources=dict((src,sum(q.get('previousCloseSource')==src for k,q in self.quotes.items() if k[0]!='IDX_I')) for src in ('code6','intradayQuoteClose','restNetChange')),exampleQuotes=list(islice((dict(symbol=self.master.get(k,{}).get('symbol'),price=q.get('price'),previousClose=q.get('previousClose'),quoteClose=q.get('quoteClose'),source=q.get('previousCloseSource')) for k,q in self.quotes.items() if k[0]!='IDX_I' and q.get('price')),5)),stocksWithPreviousClose=sum('previousClose' in q for k,q in self.quotes.items() if k[0]!='IDX_I'),connectedSockets=self.connections,subscribed=getattr(self,'subscribed',0),instrumentsWithQuotes=sum('price' in q for k,q in self.quotes.items() if k[0]!='IDX_I'),rankableStocks=(self.data or {}).get('breadth',{}).get('Total',0),expectedSockets=self.expected_sockets,stockPackets=self.stock_packets,indexPackets=self.index_packets,lastStockPacketAgeMs=round((time.time()-self.last_stock_received)*1000) if self.last_stock_received else None,socketErrors=dict(self.socket_errors),matchedIndices=sorted(m['symbol'] for k,m in self.master.items() if k[0]=='IDX_I'),quotePackets=self.received,lastPacketAgeMs=round((time.time()-self.last_received)*1000) if self.last_received else None,medianTradeAgeMs=round(statistics.median(l)) if l else None,p95TradeAgeMs=round(l[min(len(l)-1,int(.95*len(l)))]) if l else None,error=self.error,depthStatus=self.depth_status,depthConnected=self.depth_connected,depthSubscriptions=len(self.depth_active),depthPrewarmed=len(self.prewarm),depthPackets=self.depth_packets,bseFullPackets=self.full_depth_packets,cachedNseBooks=sum(k[0]=='NSE_EQ' and 'bids' in v and 'asks' in v for k,v in self.books.items()),cachedBseBooks=sum(k[0]=='BSE_EQ' and 'bids' in v and 'asks' in v for k,v in self.books.items()),marketOpen=session_open(),lastRankingMs=self.publish_ms,cacheTimestamp=(self.cached or {}).get('data',{}).get('stockTimestamp'),cacheError=self.cache_error,bootstrapStatus=self.bootstrap_status,bootstrapRows=self.bootstrap_rows,recoveryStatus=self.recovery_status,recoveryChecks=self.recovery_checks,recoveryUpdates=self.recovery_updates,bookRecoveryChecks=self.book_recovery_checks,cachedRestBooks=len(self.rest_books),bookResubscriptions=self.book_resubscriptions)
    def depth_targets(self, refresh=False):
        """Prioritize opened stocks, with optional prewarming for movers."""
        with self.lock:
            now=time.monotonic()
            self.wanted={k:t for k,t in self.wanted.items() if now-t<30}
            if refresh and self.depth_prewarm_per_side:
                data=self.data or {};self.prewarm=[]
                groups = [[r for r in data.get(field, []) if r.get('exchangeSegment') == 'NSE_EQ']
                          for field in ('advances', 'declines')]
                if self.depth_sort == 'displacement':
                    network = groups[0] + groups[1] + data.get('otherStocks', [])
                    groups = displacement_leaders(network, self.depth_prewarm_per_side)
                elif self.depth_sort != 'pct':
                    groups = [sorted(rows, key=lambda r: r.get(self.depth_sort) or 0, reverse=True) for rows in groups]
                for rows in groups:
                    self.prewarm.extend((r['exchangeSegment'], r['securityId']) for r in rows[:self.depth_prewarm_per_side])
            priority=sorted(self.wanted,key=self.wanted.get,reverse=True)
            return set(list(dict.fromkeys(priority+self.prewarm))[:50])

    @staticmethod
    def book_totals(book):
        """Use market-wide pending quantities from the same snapshot as the rows."""
        buy, sell = book.get('totalBuyQty'), book.get('totalSellQty')
        if not all(isinstance(value, (int, float)) and math.isfinite(value) for value in (buy, sell)):
            return {}
        bids = sum(x['quantity'] for x in book['bids'])
        asks = sum(x['quantity'] for x in book['asks'])
        if buy < bids or sell < asks or buy + sell <= 0:
            return {}
        return dict(totalBuyQty=buy, totalSellQty=sell)

    def request_depth(self,sid,segment='NSE_EQ'):
        key=(segment,sid);levels=5
        with self.lock:
            cached_book=(self.cached or {}).get('books',{}).get(f'{segment}:{sid}')
            if segment not in ('NSE_EQ','BSE_EQ') or (key not in self.master and key not in self.cached_rows):
                return {'status':'unavailable','levels':levels,'reason':'Instrument not eligible'}
            if key not in self.subscribed_keys and self.subscribed_keys:
                return {'status':'unavailable','levels':levels,'reason':'Instrument outside configured subscription universe'}
            if segment=='NSE_EQ':
                if key not in self.wanted:self.depth_wake.set()
                self.wanted[key]=time.monotonic()
            closed=not session_open();now=time.time()
            live_book=self.books.get(key);quick=self.quick_books.get(key);rest=self.rest_books.get(key)
            candidates=[b for b in (live_book,quick,rest,cached_book) if book_complete(b)
                        and b.get('levels', 5) == 5 and max(len(b['bids']), len(b['asks'])) <= 5]
            if closed and any(b['bids'] or b['asks'] for b in candidates):
                candidates=[b for b in candidates if b['bids'] or b['asks']]
            def fresh(b):return book_coherent(b) and not b.get('disconnected') and now-book_stamp(b)<10
            book=max(candidates,key=lambda b:(book_coherent(b),fresh(b),
                     fresh(b) and b.get('source') == 'websocket',book_stamp(b)),default=None)
            if not closed and (not book or not fresh(book)) and time.monotonic()-self.book_attempts.get(key,-1e9)>=8:
                self.recovery_wake.set()
            if not book:
                reason='Regular market closed · no cached order book' if closed else (self.depth_status if segment=='NSE_EQ' else 'Waiting for full-depth updates')
                return {'status':'closed' if closed else 'waiting','levels':levels,'reason':reason}
            bid_time=book.get('bidTime',0);ask_time=book.get('askTime',0);age=max(0,now-min(bid_time,ask_time))
            bids=sorted(book['bids'],key=lambda x:-x['price']);asks=sorted(book['asks'],key=lambda x:x['price']);b=sum(x['quantity'] for x in bids);a=sum(x['quantity'] for x in asks)
            spread=round(asks[0]['price']-bids[0]['price'],4) if bids and asks else None
            crossed=spread is not None and spread<0
            stale=not fresh(book)
            source=book.get('source','websocket')
            status='closed' if closed else 'delayed' if stale else 'quiet' if source=='rest' and book.get('unchanged') else 'updated'
            reason='Crossed book · awaiting coherent bid and ask' if crossed else 'Latest snapshot · visible orders unchanged' if status=='quiet' else 'Latest REST snapshot' if source=='rest' else None
            totals = self.book_totals(book)
            buy, sell = totals.get('totalBuyQty', b), totals.get('totalSellQty', a)
            return dict(status=status,levels=levels,source=source,bids=bids,asks=asks,**totals,imbalance=(buy-sell)/(buy+sell) if buy+sell and not crossed else None,spread=spread if not crossed else None,bidBlock=max(bids,key=lambda x:x['quantity'],default=None),askBlock=max(asks,key=lambda x:x['quantity'],default=None),ageSeconds=round(age,1),timestamp=datetime.fromtimestamp(min(bid_time,ask_time),IST).isoformat(),reason=reason)

    def depth_loop(self):
        import websocket
        backoff=2
        while not self.stop.is_set():
            ws=None;active=set()
            credentials = None
            rejected = False
            try:
                # One persistent connection, even before a stock is selected.
                credentials = self.require_credentials()
                ws=self.connect(credentials=credentials)
                ws.settimeout(.1)
                with self.lock:self.depth_connected=True;self.depth_status='Connected · awaiting five-level books'
                last_sync=-1e9;last_warm=-1e9;last=time.monotonic()
                while not self.stop.is_set() and (not self.token_service or self.credentials() == credentials):
                    now=time.monotonic()
                    if now-last_sync>=.1 or self.depth_wake.is_set():
                        changed=self.depth_wake.is_set();self.depth_wake.clear()
                        refresh=changed or now-last_warm>=5
                        wanted=self.depth_targets(refresh)
                        if refresh:last_warm=now
                        removed=active-wanted;added=wanted-active
                        if removed:subscribe(ws,sorted(removed),22)
                        if added:subscribe(ws,sorted(added),21)
                        with self.lock:
                            for k in removed:
                                if k in self.books:self.books[k]['disconnected']=True
                            self.depth_active=set(wanted)
                            for k in added:self.book_resub_attempts[k]=now
                            # Bound the NSE cache while retaining recently viewed snapshots.
                            old=[k for k in self.books if k[0]=='NSE_EQ' and k not in wanted]
                            old.sort(key=lambda k:max(self.books[k].get('bidTime',0),self.books[k].get('askTime',0)),reverse=True)
                            for k in old[150:]:self.books.pop(k,None)
                        active=wanted;last_sync=now
                        retry=self.depth_resubscribe_due(active-added)
                        if retry:
                            subscribe(ws,retry,22)
                            with self.lock:
                                for k in retry:
                                    if k in self.books:self.books[k]['disconnected']=True
                            subscribe(ws,retry,21)
                    try:opcode,raw=ws.recv_data(control_frame=True)
                    except websocket.WebSocketTimeoutException:
                        if time.monotonic()-last>45:raise RuntimeError('No depth WebSocket frames for 45s')
                        continue
                    last=time.monotonic()
                    if opcode==websocket.ABNF.OPCODE_CLOSE:raise RuntimeError('Depth closed')
                    if opcode!=websocket.ABNF.OPCODE_BINARY:continue
                    for code, packet in quote_frames(raw):
                        if isinstance(packet, dict):raise FeedDisconnect(packet['disconnect'])
                        if code != 8 or not packet:continue
                        key, fields = packet
                        if key not in active:continue
                        stamp = time.time()
                        with self.lock:
                            self.books[key] = {**fields['depth5'], 'levels': 5, 'source': 'websocket',
                                               'bidTime': stamp, 'askTime': stamp}
                            self.depth_packets += 1
                            self.depth_status = 'Receiving five-level books'
                        backoff=2
            except Exception as e:
                with self.lock:self.depth_status=safe_error('Depth feed',e)
                rejected = self.token_service is not None and dhan_auth_error(e)
            finally:
                with self.lock:
                    self.depth_connected=False;self.depth_active=set()
                    for k in active:
                        if k in self.books:self.books[k]['disconnected']=True
                if ws:
                    try:ws.close()
                    except Exception:pass
            if rejected:
                self.token_service.refresh(rejected=credentials)
            if self.token_service and (updated := self.credentials()) and updated != credentials:
                backoff = 2
                continue
            self.stop.wait(backoff);backoff=min(30,backoff*2)
    def company_info(self, segment, sid):
        key = (segment, sid)
        with self.company_info_lock:
            cached = self.company_info_cache.get(key)
            if cached and cached[0] > time.monotonic():
                return cached[1]
            pending = self.company_info_pending.get(key)
            if pending is None:
                pending = Future()
                self.company_info_pending[key] = pending
                fetch = True
            else:
                fetch = False
        if not fetch:
            return pending.result()

        data = None
        try:
            data = self.fetch_company_info(segment, sid)
        finally:
            with self.company_info_lock:
                if data is not None:
                    self.company_info_cache[key] = (time.monotonic() + COMPANY_INFO_TTL, data)
                self.company_info_pending.pop(key)
                pending.set_result(data)
        return data

    def fetch_company_info(self, segment, sid):
        def request(credentials):
            payload = dict(securityId=str(sid), exchangeSegment=segment, instrument='EQUITY',
                           metrics=COMPANY_INFO_SECTIONS, dhanClientId=credentials.client)
            return dhan_json(credentials, 'https://api.dhan.co/v2/data/companyinfo', payload, 6,
                             parse_constant=lambda _: None)

        try:
            data = self.dhan_call(request)
            if not isinstance(data, dict):
                return None
            data = data.get('data', data)
            if not isinstance(data, dict):
                return None
            sections = {}
            for name, content in data.items():
                section = COMPANY_INFO_KEYS.get(re.sub(r'[^a-z]', '', name.lower()))
                if section and content is not None:
                    sections[section] = content
            return sections or None
        except (OSError, HTTPReadError, ValueError):
            return None

    def candles(self, segment, sid, day):
        with self.lock:
            eligible = ((segment, sid) in self.master or (segment, sid) in self.cached_rows)
        if segment not in ('NSE_EQ', 'BSE_EQ') or not eligible:
            return {'status':'unavailable', 'history':[]}
        try:
            day = datetime.strptime(day, '%Y-%m-%d').date()
        except ValueError:
            return {'status':'unavailable', 'history':[]}

        def lifetime(result):
            points = result['history']
            if not points:
                return 3
            wall = time.time()
            if day < datetime.fromtimestamp(wall, IST).date():
                return 600
            expected_close = int((wall - 3) // 60) * 60
            return 30 if epoch(points[-1]['t']) >= expected_close else 3

        return self.cached_history((segment, sid, str(day)), lambda: self.fetch_candles(segment, sid, day), lifetime)

    def chart_history(self, segment, sid, interval, before=None):
        with self.lock:
            eligible = (segment, sid) in self.master or (segment, sid) in self.cached_rows
        if segment not in ('NSE_EQ', 'BSE_EQ') or not eligible:
            return {'status': 'unavailable', 'candles': [], 'nextBefore': None}

        now = datetime.now(IST)
        start, end, next_before = history_window(interval, now.date(), before)
        if start >= end:
            return {'status': 'updated', 'candles': [], 'nextBefore': None}

        def fetch():
            payload = dict(securityId=str(sid), exchangeSegment=segment, instrument='EQUITY',
                           oi=False, fromDate=start.isoformat(), toDate=end.isoformat())
            daily = interval == '1D'
            if daily:
                payload['expiryCode'] = 0
            else:
                payload['interval'] = INTRADAY_INTERVALS[interval]
            try:
                response = self.history_request('historical' if daily else 'intraday', payload)
                candles = chart_bars(response, start, end, time.time())
                return {'status': 'updated', 'candles': candles, 'nextBefore': next_before}
            except (AttributeError, KeyError, TypeError, ValueError, OSError, HTTPReadError, OverflowError) as exc:
                return {'status': 'unavailable', 'candles': [], 'nextBefore': None,
                        'reason': safe_error('Historical data', exc)}

        def lifetime(result):
            if result['status'] != 'updated':
                return 5
            return 30 if end > now.date() else 3600

        return self.cached_history(('chart', segment, sid, interval, start, end), fetch, lifetime,
                                   cache=self.chart_history_cache, limit=48)

    def order_block_context(self, segment, sid, day):
        with self.lock:
            eligible = (segment, sid) in self.master or (segment, sid) in self.cached_rows
        if segment not in ('NSE_EQ', 'BSE_EQ') or not eligible:
            return {'status': 'unavailable'}
        try:
            day = datetime.strptime(day, '%Y-%m-%d').date()
        except ValueError:
            return {'status': 'unavailable'}
        if day > datetime.now(IST).date():
            return {'status': 'unavailable'}

        def fetch():
            try:
                body = self.history_request('historical', dict(
                    securityId=str(sid), exchangeSegment=segment, instrument='EQUITY', expiryCode=0, oi=False,
                    fromDate=str(day - timedelta(days=120)), toDate=str(day),
                ))
                ranges = {}
                for stamp, high, low in zip(body['timestamp'], body['high'], body['low']):
                    if not all(isinstance(value, (float, int)) and math.isfinite(value) and value > 0
                               for value in (stamp, high, low)) or high < low:
                        continue
                    session = datetime.fromtimestamp(stamp, IST).date()
                    if session < day:
                        ranges[session] = high - low
                previous = sorted(ranges)[-50:]
                if len(previous) != 50:
                    return {'status': 'unavailable', 'sessions': len(previous)}
                return {'status': 'updated', 'sessions': 50,
                        'averageRange': statistics.mean(ranges[session] for session in previous)}
            except (KeyError, TypeError, ValueError, OSError, HTTPReadError, OverflowError):
                return {'status': 'unavailable'}

        return self.cached_history(('daily-range', segment, sid, str(day)), fetch,
                                   lambda result: 3600 if result['status'] == 'updated' else 30)

    def cached_history(self, key, fetch, lifetime, *, cache=None, limit=512):
        cache = self.history_cache if cache is None else cache
        with self.history_lock:
            cached = cache.get(key)
            if cached and time.monotonic() - cached[0] < lifetime(cached[1]):
                return cached[1]
            pending = self.history_pending.get(key)
            owner = pending is None
            if owner:
                pending = Future()
                self.history_pending[key] = pending
        if not owner:
            return pending.result()

        try:
            result = fetch()
        except Exception as exc:
            with self.history_lock:
                self.history_pending.pop(key)
                pending.set_exception(exc)
            raise
        with self.history_lock:
            if len(cache) >= limit and key not in cache:
                cache.pop(next(iter(cache)))
            cache[key] = (time.monotonic(), result)
            self.history_pending.pop(key)
            pending.set_result(result)
        return result

    def adr_loop(self):
        while not self.stop.is_set():
            with self.lock:
                day = self.day
            if day is not None:
                self.refresh_adr(day)
            if self.stop.wait(60 if day is not None else 1):
                return

    def refresh_adr(self, day):
        with self.lock:
            if day != self.day:
                return
            if self.adr_day != day:
                self.adr_day = day
                self.adr_cache = {}
                self.historical_closes = {}
            keys = [key for key in self.master if key[0] == 'NSE_EQ'
                    and (key not in self.adr_cache or key not in self.historical_closes)]

        failures = 0
        prior_session = last_session_day(datetime.combine(day, clock_time.min, IST) - timedelta(seconds=1))
        for segment, sid in keys:
            with self.lock:
                if self.stop.is_set() or day != self.day:
                    return
            try:
                candles = self.history_request('historical', dict(
                    securityId=str(sid), exchangeSegment=segment, instrument='EQUITY', expiryCode=0, oi=False,
                    fromDate=str(day - timedelta(days=90)), toDate=str(day),
                ))
                baseline, prior_close = daily_reference(candles, day, prior_session)
            except (KeyError, TypeError, ValueError, OSError, HTTPReadError, OverflowError):
                failures += 1
                if failures == 3:
                    return
                continue
            failures = 0
            with self.lock:
                if day != self.day:
                    return
                self.adr_cache[segment, sid] = baseline
                self.historical_closes[segment, sid] = prior_close
                self.mark_quote_changed((segment, sid))

    def history_request(self, endpoint, payload):
        def request(credentials):
            with self.history_slots:
                with self.history_rate_lock:
                    if self.stop.wait(max(0, self.history_next-time.monotonic())):
                        return {}
                    self.history_next = time.monotonic()+.25
                return dhan_json(credentials, 'https://api.dhan.co/v2/charts/' + endpoint, payload, 6)
        return self.dhan_call(request)

    def fetch_candles(self, segment, sid, day):
        try:
            body = self.history_request('intraday', dict(
                securityId=str(sid), exchangeSegment=segment, instrument='EQUITY', interval='1', oi=False,
                fromDate=f'{day} 09:15:00', toDate=f'{day} 15:30:00',
            ))
            now = time.time()
            points = {}
            volumes = body.get('volume')
            if not isinstance(volumes, list):
                volumes = []
            for index, (t, o, h, l, c) in enumerate(zip(*(body[k] for k in ('timestamp', 'open', 'high', 'low', 'close')))):
                if not all(isinstance(n, (int, float)) and math.isfinite(n) and n > 0 for n in (t,o,h,l,c)):
                    continue
                if l > min(o,c) or h < max(o,c) or t+60 > now or datetime.fromtimestamp(t,IST).date() != day:
                    continue
                volume = volumes[index] if index < len(volumes) else None
                if not isinstance(volume, (int, float)) or not math.isfinite(volume) or volume < 0:
                    volume = None
                points[t] = dict(t=datetime.fromtimestamp(t+60,IST).isoformat(), price=c, open=o,
                                 high=h, low=l, close=c, volume=volume, kind='minuteClose')
            return {'status':'updated', 'history':[points[t] for t in sorted(points)]}
        except Exception as e:
            return {'status':'unavailable', 'history':[], 'reason':safe_error('Historical data', e)}

    def stock(self,segment,sid):
        key=(segment,sid)
        with self.lock:
            q=self.quotes.get(key);m=self.master.get(key)
            _,use_cache=self.display()
            if use_cache and self.cached:
                cached=self.cached_rows.get(key)
                if cached and (not q or not q.get('tradeTime') or cached.get('tradeTime',0)>q['tradeTime']):return cached
            if not q or not m or not q.get('price') or not q.get('tradeTime'):return None
            vol=q.get('volume');atp=q.get('atp');value=vol*atp if vol is not None and atp and atp>0 else None
            close = self.historical_closes.get(key) if self.adr_day == self.day else None
            quote_session_open = session_open() and self.day == datetime.now(IST).date()
            change = quote_change(q, close, market_open=quote_session_open, stale_code6=(
                q.get('previousCloseSource') == 'code6' and self.prev_close_days.get(key, self.day) != self.day
            ))
            row = {**m,**q,**change,'value':value,'valueText':amount_text(value),'volumeText':amount_text(vol),'timestamp':datetime.fromtimestamp(q['tradeTime'],IST).isoformat(),'history':thin(list(self.hist[key]),120)}
            candle = self.forming_candles.get(key)
            if candle and candle[0] == int(time.time()) // 60 and self.connections:
                minute, opened, high, low, close = candle
                row['formingCandle'] = dict(t=datetime.fromtimestamp((minute+1)*60, IST).isoformat(),
                                            open=opened, high=high, low=low, close=close)
            return row
