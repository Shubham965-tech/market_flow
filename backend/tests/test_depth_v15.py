import json, struct, time, unittest
from datetime import datetime
from unittest.mock import Mock, patch
from fastapi.testclient import TestClient
import app as server
from dhan_live import Live, parse_quote, quote_frames
from market import IST
from session import session_open

def full_packet(sid=532540,stamp=None):
    return (struct.pack('<BHBi',8,162,4,sid)
            +struct.pack('<fHIfIIIIIIffff',101.,2,stamp or int(time.time()),100.,5000,100,200,0,0,0,99.,98.,102.,97.)
            +b''.join(struct.pack('<IIHHff',100*(i+1),50*(i+1),2,3,100.5-i*.5,101.5+i*.5) for i in range(5)))

class DepthTests(unittest.TestCase):
    def setUp(self):
        self.live=Live();self.key=('BSE_EQ',532540);self.nse=('NSE_EQ',1333)
        self.live.token, self.live.client = 'fixture-token', 'fixture-client'
        self.live.master={k:dict(id=str(k),symbol='TEST',securityId=k[1],exchangeSegment=k[0],venue=k[0][0],equity=True) for k in (self.key,self.nse)}
        self.live.subscribed_keys=set(self.live.master)
    def test_full_packet(self):
        raw=full_packet();self.assertEqual(len(raw),162)
        key,fields=parse_quote(raw);self.assertEqual(key,self.key);self.assertEqual(fields['quoteClose'],98.)
        self.assertEqual(fields['volume'],5000);self.assertEqual(fields['open'],99.);self.assertEqual(fields['high'],102.);self.assertEqual(len(fields['depth5']['bids']),5)
        self.assertEqual(fields['depth5']['asks'][4],dict(price=103.5,quantity=250,orders=3))
        self.assertEqual([code for code,_ in quote_frames(raw+raw)],[8,8])
    def test_focused_nse_full_feed_populates_book_without_overwriting_quote(self):
        self.live.wanted[self.nse] = time.monotonic()
        raw = bytearray(full_packet(sid=1333))
        raw[3] = 1
        socket = Mock()

        def receive(**kwargs):
            self.live.stop.set()
            return 2, raw

        socket.recv_data.side_effect = receive
        with patch.object(self.live, 'connect', return_value=socket) as connect:
            self.live.depth_loop()
        connect.assert_called_once_with(credentials=self.live.credentials())
        subscription = json.loads(socket.send.call_args.args[0])
        self.assertEqual(subscription['RequestCode'], 21)
        self.assertEqual(subscription['InstrumentList'], [{'ExchangeSegment': 'NSE_EQ', 'SecurityId': '1333'}])
        self.assertEqual(len(self.live.books[self.nse]['bids']), 5)
        self.assertEqual(len(self.live.books[self.nse]['asks']), 5)
        self.assertNotIn(self.nse, self.live.quotes)

    @patch('dhan_live.session_open',return_value=True)
    def test_bse_cache_and_analytics(self,_):
        self.live.ingest(*parse_quote(full_packet()));book=self.live.request_depth(532540,'BSE_EQ')
        self.assertEqual(book['levels'],5);self.assertEqual(book['status'],'updated');self.assertEqual(book['spread'],1);self.assertAlmostEqual(book['imbalance'],1/3);self.assertEqual(book['bidBlock']['quantity'],500)
        self.assertNotIn('depth5',self.live.quotes[self.key]);self.assertNotIn(self.key,self.live.wanted)
        self.assertEqual(self.live.status()['cachedBseBooks'],1)
        self.live.books[self.key]['disconnected']=True
        self.assertEqual(self.live.request_depth(532540,'BSE_EQ')['status'],'delayed')
    @patch('dhan_live.session_open',return_value=False)
    def test_closed_cache(self,_):
        self.live.ingest(*parse_quote(full_packet()));book=self.live.request_depth(532540,'BSE_EQ');self.assertEqual(book['status'],'closed');self.assertEqual(len(book['bids']),5)
        empty=self.live.request_depth(1333);self.assertEqual(empty['status'],'closed');self.assertEqual(empty['levels'],5)
    def test_selection_priority_and_limit(self):
        rows=lambda start:[dict(exchangeSegment='NSE_EQ',securityId=i) for i in range(start,start+22)]
        self.live.data={'advances':rows(1),'declines':rows(100)}
        self.live.depth_prewarm_per_side=0
        self.assertEqual(self.live.depth_targets(True),set())
        self.live.depth_prewarm_per_side=18
        warm=self.live.depth_targets(True);self.assertEqual(len(warm),36);self.assertIn(('NSE_EQ',1),warm)
        self.live.wanted={('NSE_EQ',i):time.monotonic() for i in range(200,230)}
        targets=self.live.depth_targets();self.assertEqual(len(targets),50);self.assertTrue(set(self.live.wanted)<=targets)
        self.live.wanted={('NSE_EQ',999):time.monotonic()-31};self.assertEqual(self.live.depth_targets(),warm)
    @patch('app.session_open',return_value=True)
    @patch('dhan_live.session_open',return_value=True)
    def test_bse_browser_stream(self,*_):
        self.live.ingest(self.key,{'previousClose':98});self.live.ingest(*parse_quote(full_packet()));self.live.publish()
        with patch.object(server,'live',self.live),patch.object(self.live,'start'),TestClient(server.app) as c:
            with c.websocket_connect('/ws/stock?segment=BSE_EQ&id=532540') as ws:
                result=ws.receive_json();self.assertEqual(result['book']['levels'],5);self.assertEqual(result['row']['price'],101);self.assertEqual(result['book']['status'],'updated')
                fields=parse_quote(full_packet())[1];fields['depth5']['bids'][0]['quantity']=10000;self.live.ingest(self.key,fields);ws.send_text('refresh')
                self.assertEqual(ws.receive_json()['book']['bidBlock']['quantity'],10000)
    @patch('app.session_open',return_value=False)
    def test_closed_dashboard(self,_):
        with patch.object(server,'live',self.live),patch.object(self.live,'start'),TestClient(server.app) as c:
            self.assertEqual(c.get('/api/market').json()['status'],'closed')
    def test_session_calendar(self):
        with patch.dict('os.environ',{'MARKET_HOLIDAYS':'','MARKET_SPECIAL_SESSIONS':''}):
            for day,h,m,expected in [(3,9,14,False),(3,9,15,True),(3,15,29,True),(3,15,30,False),(5,11,0,False),(25,11,0,False)]:
                self.assertEqual(session_open(datetime(2026,12,day,h,m,tzinfo=IST)),expected)
        with patch.dict('os.environ',{'MARKET_SPECIAL_SESSIONS':'2026-12-05,10:00,11:00'}):self.assertTrue(session_open(datetime(2026,12,5,10,30,tzinfo=IST)))
