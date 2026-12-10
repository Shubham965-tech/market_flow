import time, unittest
from unittest.mock import patch
from dhan_live import Live
from identity import unique_rows
from test_depth_v15 import full_packet
from dhan_live import parse_quote
from fastapi.testclient import TestClient
import app as server

class V17Tests(unittest.TestCase):
    def row(self,segment,sid,symbol,isin=None):
        return dict(id=f'{segment}:{sid}',exchangeSegment=segment,securityId=sid,symbol=symbol,isin=isin,venue=segment[0],equity=True,series='EQ')
    def test_identity(self):
        n=self.row('NSE_EQ',1,'PCJEWELLER');b=self.row('BSE_EQ',2,' pcjeweller ')
        self.assertEqual(unique_rows([b,n]),[n]);self.assertEqual(unique_rows([n,b]),[n]);self.assertEqual(unique_rows([b]),[b])
        n={**n,'isin':'INE785M01013'};b={**b,'symbol':'OTHER','isin':'INE785M01013'}
        self.assertEqual(unique_rows([b,n]),[n]);self.assertEqual(len(unique_rows([n,{**b,'symbol':'PCJEWELLER','isin':'INE123A01012'}])),2)
    def test_cross_side_breadth_and_ranking(self):
        live=Live();n=self.row('NSE_EQ',1,'IDEA');b=self.row('BSE_EQ',2,'IDEA');other=self.row('BSE_EQ',3,'ONLYBSE')
        for row,p in [(n,99),(b,110),(other,101)]:
            k=(row['exchangeSegment'],row['securityId']);live.master[k]=row
            live.ingest(k,{'previousClose':100});live.ingest(k,dict(price=p,tradeTime=int(time.time()),volume=50000,atp=100))
        live.publish();self.assertEqual(live.data['breadth'],dict(Advances=1,Declines=1,Unchange=0,Total=2));self.assertEqual(live.data['declines'][0]['id'],n['id']);self.assertEqual(live.data['advances'][0]['id'],other['id'])
    @patch('dhan_live.session_open',return_value=True)
    def test_five_level_stream_and_cached_fallback(self,_):
        l=Live();k=('NSE_EQ',1333);l.master[k]=self.row(*k,'TEST');l.subscribed_keys={k}
        _,fields=parse_quote(full_packet());l.ingest(k,fields)
        q=l.request_depth(1333);self.assertEqual(q['levels'],5);self.assertEqual(q['status'],'updated');self.assertEqual(len(q['bids']),5);self.assertTrue(l.depth_wake.is_set())
        now=time.time();l.books[k]={'levels':5,'source':'websocket','bids':[dict(price=100.5,quantity=300,orders=2)],'asks':[dict(price=101.5,quantity=200,orders=1)],'bidTime':now,'askTime':now}
        self.assertEqual(l.request_depth(1333)['bidBlock']['quantity'],300)
        l.books[k]['disconnected']=True;self.assertEqual(l.request_depth(1333)['levels'],5)
        l.quick_books[k]['disconnected']=True;self.assertEqual(l.request_depth(1333)['status'],'delayed')
    def test_warm_uses_sort(self):
        l=Live();l.depth_prewarm_per_side=18;l.data={'advances':[dict(exchangeSegment='NSE_EQ',securityId=i,volume=i) for i in range(1,30)],'declines':[]};l.depth_sort='volume';targets=l.depth_targets(True)
        self.assertIn(('NSE_EQ',29),targets);self.assertNotIn(('NSE_EQ',1),targets)
    @patch('app.session_open',return_value=True)
    @patch('dhan_live.session_open',return_value=True)
    def test_stock_stream_quick_cache(self,*_):
        l=Live();k=('NSE_EQ',1333);l.master[k]=self.row(*k,'TEST');l.subscribed_keys={k};l.ingest(k,{'previousClose':98});l.ingest(k,parse_quote(full_packet())[1]);l.publish()
        with patch.object(server,'live',l),patch.object(l,'start'),TestClient(server.app) as c:
            with c.websocket_connect('/ws/stock?segment=NSE_EQ&id=1333') as w:
                self.assertEqual(w.receive_json()['book']['levels'],5)
                now=time.time();l.books[k]=dict(levels=5,source='websocket',bids=[dict(price=100,quantity=300,orders=1)],asks=[dict(price=102,quantity=100,orders=1)],bidTime=now,askTime=now)
                self.assertEqual(w.receive_json()['book']['bidBlock']['quantity'],300)
