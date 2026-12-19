import unittest,time,struct
from unittest.mock import patch
from fastapi.testclient import TestClient
import app as server
from dhan_live import Live,read_master,parse_quote,subscribe,safe_error,FeedDisconnect
class StreamTest(unittest.TestCase):
    def setUp(self):
        self.live=Live();self.live.master=read_master('SEM_EXM_EXCH_ID,SEM_SEGMENT,SEM_SMST_SECURITY_ID,SEM_INSTRUMENT_NAME,SEM_TRADING_SYMBOL,SEM_SERIES\nNSE,E,1333,EQUITY,HDFCBANK,EQ\nNSE,I,25,INDEX,BANKNIFTY,\nBSE,E,500001,EQUITY,TEST,\n')
        self.patch=patch.object(server,'live',self.live);self.patch.start();self.addCleanup(self.patch.stop)
        for target in ('app.session_open','dhan_live.session_open'):
            p=patch(target,return_value=True);p.start();self.addCleanup(p.stop)
    def seed(self):
        now=int(time.time());self.live.expected_sockets=1;self.live.connections=1
        for seg,sid,code,p,prev in [(1,1333,4,101,100),(0,25,2,50001,50000)]:
            k=('NSE_EQ' if seg==1 else 'IDX_I',sid)
            self.live.ingest(k,{'previousClose':prev})
            raw=struct.pack('<BHBi',code,50 if code==4 else 16,seg,sid)+(struct.pack('<fHIfIIIffff',p,1,now,100,50000,5,6,100,0,102,99) if code==4 else struct.pack('<fI',p,now))
            key,fields=parse_quote(raw);self.live.ingest(key,fields)
        self.live.publish()
    def test_no_fallback(self):
        self.live.error='Market data credentials are missing'
        with patch.object(self.live,'start'),TestClient(server.app) as c:
            with c.websocket_connect('/ws/market') as w:
                b=w.receive_json();self.assertEqual(b['source'],'Market data');self.assertEqual(b['status'],'error');self.assertIsNone(b['data'])

    def test_nse_quote_subscriptions_are_batched_and_preserve_ticker_indices(self):
        from unittest.mock import Mock

        with patch.dict('os.environ', {'DHAN_NSE_FEED_MODE': ''}):
            feed = Live()
        feed.token, feed.client = 'fixture-token', 'fixture-client'
        ws = Mock()

        def finish(**_):
            feed.stop.set()
            return 8, b''

        ws.recv_data.side_effect = finish
        keys = [('NSE_EQ', index) for index in range(101)] + [('IDX_I', 25)]
        with patch.object(feed, 'connect', return_value=ws):
            feed.quote_loop(keys)
        messages = [server.json.loads(call.args[0]) for call in ws.send.call_args_list]
        self.assertEqual([(msg['RequestCode'], msg['InstrumentCount']) for msg in messages],
                         [(17, 100), (17, 1), (15, 1)])

    def test_current_rest_price_can_coexist_with_delayed_equity_websocket(self):
        self.seed()
        key = ('NSE_EQ', 1333)
        original_time = self.live.quotes[key]['tradeTime']
        self.live.latest_equity_trade = 0
        self.live.ingest(key, dict(price=99, tradeTime=original_time-40, volume=30000))
        self.assertEqual(self.live.quotes[key]['price'], 101)
        self.assertEqual(self.live.latest_equity_trade, original_time-40)
        with patch.object(self.live, 'start'), TestClient(server.app) as client:
            info = client.get('/api/market').json()
            self.assertEqual(info['status'], 'partial')
            self.assertGreaterEqual(info['stream']['latestEquityTradeAgeMs'], 40000)
    def test_market_and_stock_websockets(self):
        self.seed()
        with patch.object(self.live,'start'),TestClient(server.app) as c:
            with c.websocket_connect('/ws/market') as w:
                b=w.receive_json();self.assertEqual(b['status'],'connected');self.assertEqual(b['data']['breadth']['Total'],1);self.assertEqual(b['data']['benchmarks'][1]['last'],50001)
                self.live.ingest(('NSE_EQ',1333),dict(price=103,tradeTime=int(time.time()),volume=60000,atp=101));self.live.publish();w.send_text('refresh');self.assertEqual(w.receive_json()['data']['advances'][0]['price'],103)
            with c.websocket_connect('/ws/stock?segment=NSE_EQ&id=1333') as w:
                b=w.receive_json();self.assertEqual(b['row']['price'],103);self.assertEqual(b['book']['status'],'waiting');self.assertIn(('NSE_EQ',1333),self.live.wanted)
                self.live.books[('NSE_EQ',1333)]={'bids':[{'price':102.95,'quantity':100,'orders':2}],'asks':[{'price':103.05,'quantity':50,'orders':1}],'bidTime':time.time(),'askTime':time.time()};w.send_text('refresh');b=w.receive_json();self.assertEqual(b['book']['status'],'updated');self.assertAlmostEqual(b['book']['imbalance'],1/3)
            self.live.connections=0;self.assertEqual(c.get('/api/market').json()['status'],'stale')
    def test_stream_survives_idle_receive_windows(self):
        self.seed()
        with patch.object(self.live,'start'),TestClient(server.app) as c:
            with c.websocket_connect('/ws/market') as w:
                self.assertEqual(w.receive_json()['data']['advances'][0]['price'],101)
                time.sleep(.8)
                self.live.ingest(('NSE_EQ',1333),dict(price=104,tradeTime=int(time.time()),volume=61000,atp=101));self.live.publish()
                self.assertEqual(w.receive_json()['data']['advances'][0]['price'],104)
                self.assertEqual(c.get('/api/feed/status').json()['previousClosePackets'],2)
                self.assertEqual(c.get('/api/dhan/status').status_code, 404)
    def test_compact_stream_push_and_refresh(self):
        self.seed()
        with patch.object(self.live,'start'),TestClient(server.app) as c:
            with c.websocket_connect('/ws/market?delta=1') as w:
                first = w.receive_json()
                self.assertEqual(first['type'], 'snapshot')
                self.assertEqual(first['data']['advances'][0]['price'], 101)
                self.live.ingest(('NSE_EQ',1333),dict(price=99,tradeTime=int(time.time()),volume=61000,atp=101))
                self.live.publish()
                change = w.receive_json()
                self.assertEqual(change['type'], 'delta')
                self.assertEqual(change['data']['advances'], [])
                self.assertEqual(change['data']['declines'], [first['data']['advances'][0]['id']])
                self.assertEqual(change['data']['rows'][0]['price'], 99)
                w.send_text('refresh')
                self.assertEqual(w.receive_json()['type'], 'snapshot')

    def test_field_patches_send_only_changed_price_data_and_history_tail(self):
        self.seed()
        with patch.object(self.live, 'start'), TestClient(server.app) as client:
            with client.websocket_connect('/ws/market?delta=1&compact=1') as ws:
                initial = ws.receive_json()['data']['advances'][0]
                self.live.ingest(('NSE_EQ', 1333), {
                    'price': 101.5, 'tradeTime': initial['tradeTime'], 'volume': 50100, 'atp': 100,
                })
                self.live.publish()
                patch_data = ws.receive_json()['data']
                self.assertNotIn('rows', patch_data)
                quote = patch_data['rowPatches'][0]
                self.assertEqual(quote['id'], initial['id'])
                self.assertEqual(quote['fields']['price'], 101.5)
                self.assertNotIn('symbol', quote['fields'])
                self.assertNotIn('history', quote['fields'])
                self.assertEqual(quote['historyTail'][1][-1]['price'], 101.5)

    def test_stock_stream_sends_same_second_trades_without_republishing_market(self):
        self.seed()
        key = ('NSE_EQ', 1333)
        with patch.object(self.live, 'start'), TestClient(server.app) as client:
            with client.websocket_connect('/ws/stock?segment=NSE_EQ&id=1333&compact=1') as ws:
                initial = ws.receive_json()
                self.assertEqual(initial['type'], 'snapshot')
                trade_time = initial['row']['tradeTime']
                revision = self.live.rev
                self.assertTrue(self.live.stock_listeners[key])
                self.live.ingest(key, dict(price=101.5, tradeTime=trade_time, volume=50100))
                updated = ws.receive_json()
                self.assertEqual(updated['type'], 'delta')
                self.assertNotIn('book', updated)
                self.assertEqual(updated['rowPatch']['fields']['price'], 101.5)
                self.assertNotIn('history', updated['rowPatch']['fields'])
                self.assertEqual(updated['rowPatch']['historyTail'][1][-1]['price'], 101.5)
                self.assertEqual(self.live.rev, revision)

                # The same exchange second can contain both recent and delayed trades.
                self.live.ingest(key, dict(price=99, tradeTime=trade_time, volume=50050))
                self.assertEqual(self.live.stock(*key)['price'], 101.5)
                ws.send_text('refresh')
                self.assertEqual(ws.receive_json()['type'], 'snapshot')

    def test_depth_only_packet_does_not_advance_trade_receipt(self):
        self.seed()
        key = ('NSE_EQ', 1333)
        row = self.live.stock(*key)
        samples = len(self.live.lags)
        with patch('dhan_live.time.time', return_value=row['tradeTime'] + 1):
            self.live.ingest(key, dict(price=row['price'], tradeTime=row['tradeTime'], volume=row['volume'],
                                       depth5={'bids': [], 'asks': []}))
        self.assertEqual(self.live.stock(*key)['quoteReceivedAt'], row['quoteReceivedAt'])
        self.assertEqual(len(self.live.lags), samples)
        self.assertIn(key, self.live.quick_books)

    def test_subscription_and_errors(self):
        class WS:
            def __init__(self):self.messages=[]
            def send(self,s):self.messages.append(s)
        import json
        w=WS();subscribe(w,[('NSE_EQ',i) for i in range(205)],17);self.assertEqual([json.loads(x)['InstrumentCount'] for x in w.messages],[100,100,5]);self.assertIn('805',safe_error('feed',FeedDisconnect(805)))
