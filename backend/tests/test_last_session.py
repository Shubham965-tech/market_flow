import io,json,tempfile,unittest
from datetime import datetime
from pathlib import Path
from unittest.mock import patch,MagicMock
from fastapi.testclient import TestClient
import app as server
from dhan_live import Live
from last_session import snapshot_quote,last_session_day,read_snapshot
from market import IST

class LastSessionTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.addCleanup(self.tmp.cleanup)
        self.path=Path(self.tmp.name)/'session.json'
        self.key=('NSE_EQ',1333);self.idx=('IDX_I',13)
        self.master={self.key:dict(id='D:NSE_EQ:1333',symbol='TEST',exchangeSegment='NSE_EQ',securityId=1333,venue='N',equity=True),self.idx:dict(id='D:IDX_I:13',symbol='NIFTY 50',exchangeSegment='IDX_I',securityId=13,equity=False)}
        self.now=datetime(2026,12,3,15,48,tzinfo=IST);self.trade=int(datetime(2026,12,3,15,29,58,tzinfo=IST).timestamp())
        self.live=self.new()
    def new(self):
        l=Live();l.cache_path=self.path;l.master=self.master
        l.token, l.client = 'fixture-token', 'fixture-client'
        return l
    def seed(self):
        with patch('dhan_live.time.time',return_value=self.now.timestamp()):
            self.live.ingest(self.key,{'previousClose':100});self.live.ingest(self.key,dict(price=105,tradeTime=self.trade,volume=50000,atp=101,open=100,high=106,low=99));self.live.ingest(self.idx,{'previousClose':25000});self.live.ingest(self.idx,dict(price=25100,tradeTime=self.trade))
        self.live.publish();self.live.persist()
    def test_restart_closed_and_index_only(self):
        self.seed();l=self.new();l.restore_cache()
        with patch('app.session_open',return_value=False),patch('dhan_live.session_open',return_value=False),patch.object(server,'live',l),patch.object(l,'start'),TestClient(server.app) as c:
            with c.websocket_connect('/ws/market') as ws:
                b=ws.receive_json();self.assertTrue(b['cached']);self.assertEqual(b['status'],'closed');self.assertEqual(b['data']['advances'][0]['price'],105)
            with patch('dhan_live.time.time',return_value=self.now.timestamp()):l.ingest(self.idx,dict(price=25200,tradeTime=self.trade+1))
            l.publish();l.persist()
            self.assertEqual(c.get('/api/market').json()['data']['breadth']['Total'],1)
            with c.websocket_connect('/ws/stock?segment=NSE_EQ&id=1333') as ws:self.assertEqual(ws.receive_json()['row']['price'],105)
        self.assertEqual(read_snapshot(self.path)['data']['breadth']['Total'],1)
    def test_rest_uses_net_change_not_current_close(self):
        raw={'last_price':105,'net_change':5,'last_trade_time':'03/12/2026 15:29:58','average_price':101,'volume':50000,'ohlc':{'close':104,'open':100,'high':106,'low':99}}
        q=snapshot_quote(raw,self.now.date(),self.now.timestamp());self.assertEqual(q['previousClose'],100);self.assertEqual(q['tradeTime'],self.trade)
        self.assertIsNone(snapshot_quote({**raw,'last_trade_time':'01/01/1980 00:00:00'},self.now.date(),self.now.timestamp()))
        self.assertIsNone(snapshot_quote({k:v for k,v in raw.items() if k!='net_change'},self.now.date(),self.now.timestamp()))
        response=io.BytesIO(json.dumps({'status':'success','data':{'NSE_EQ':{'1333':raw}}}).encode())
        with patch('dhan_live.last_session_day',return_value=self.now.date()),patch('dhan_live.time.time',return_value=self.now.timestamp()),patch('dhan_live.urlopen',return_value=response),patch.object(self.live.stop,'wait',return_value=False):self.live.bootstrap([self.key])
        self.live.publish();self.assertEqual(self.live.data['breadth']['Total'],1);self.assertAlmostEqual(self.live.data['advances'][0]['pct'],5);self.assertEqual(self.live.stock_packets,0)
    def test_cache_survives_closed_empty_book(self):
        self.seed();self.live.books[self.key]={'bids':[dict(price=104,quantity=20,orders=1)],'asks':[dict(price=106,quantity=10,orders=1)],'bidTime':self.now.timestamp(),'askTime':self.now.timestamp()};self.live.persist()
        l=self.new();l.restore_cache()
        with patch('dhan_live.session_open',return_value=False):self.assertEqual(l.request_depth(1333)['bidBlock']['price'],104)

    def test_after_hours_daily_close_fills_missing_quote_until_trade_arrives(self):
        missing = ('NSE_EQ', 21951)
        self.live.master[missing] = dict(id='D:NSE_EQ:21951', symbol='HFCL', exchangeSegment='NSE_EQ',
                                         securityId=21951, equity=True)
        raw = {'last_price': 105, 'net_change': 5, 'last_trade_time': '03/12/2026 15:29:58'}
        bars = {'timestamp': [datetime(2026, 12, day, tzinfo=IST).timestamp() for day in (2, 3)],
                'close': [178.67, 178.45]}
        with patch('dhan_live.session_open', return_value=False), \
             patch('dhan_live.last_session_day', side_effect=lambda now=None: self.now.date() if now is None else last_session_day(now)), \
             patch('dhan_live.time.time', return_value=self.now.timestamp()), \
             patch.object(self.live, 'rest_quotes', return_value={'NSE_EQ': {'1333': raw}}), \
             patch.object(self.live, 'history_request', return_value=bars):
            self.live.bootstrap([self.key, missing])
            self.live.publish()
            row = self.live.stock(*missing)
            self.assertEqual(row['priceSource'], 'dailyClose')
            self.assertEqual(row['price'], 178.45)
            self.assertAlmostEqual(row['previousClose'], 178.67)
            self.assertEqual(row['history'], [])
            self.assertEqual(self.live.data['breadth']['Total'], 2)
            self.assertEqual(self.live.data['dailyCloseCount'], 1)

            self.live.ingest(missing, dict(price=179.0, tradeTime=self.trade))
            self.live.publish()
            self.assertNotIn('priceSource', self.live.stock(*missing))
            self.assertEqual(self.live.data['dailyCloseCount'], 0)

    def test_calendar(self):
        self.assertEqual(str(last_session_day(datetime(2026,12,5,11,tzinfo=IST))),'2026-12-04')
        self.assertEqual(str(last_session_day(datetime(2026,12,4,8,tzinfo=IST))),'2026-12-03')
    def test_corrupt_cache(self):
        self.path.write_text('{bad');self.live.restore_cache();self.assertIsNone(self.live.cached)
