import unittest
from unittest.mock import patch
from datetime import datetime
from dhan_live import Live, rest_depth
from market import IST

class BookRecoveryTests(unittest.TestCase):
    def setUp(self):
        self.l=Live();self.now=datetime(2026,12,4,12,15,tzinfo=IST).timestamp()
        self.n=('NSE_EQ',1);self.b=('BSE_EQ',2)
        self.l.master={k:dict(exchangeSegment=k[0],securityId=k[1],symbol=str(k[1])) for k in (self.n,self.b)}
        self.l.subscribed_keys=set(self.l.master)
        for target,val in [('dhan_live.time.time',self.now),('dhan_live.time.monotonic',1000),('dhan_live.session_open',True)]:
            p=patch(target,return_value=val);p.start();self.addCleanup(p.stop)
    def raw(self,bid=100,ask=101):
        return dict(depth=dict(buy=[dict(price=bid,quantity=10,orders=2)],sell=[dict(price=ask,quantity=20,orders=3)]),buy_quantity=100,sell_quantity=200)
    def wsbook(self,key,stamp,levels=5,raw=None):
        obj={**rest_depth(raw or self.raw()),'bidTime':stamp,'askTime':stamp,'levels':levels,'source':'websocket','disconnected':False}
        target=self.l.quick_books if key==self.n and levels==5 else self.l.books
        target[key]=obj;return obj
    def test_parse_depth_and_empty_side(self):
        book=rest_depth(self.raw());self.assertEqual(book['totalBuyQty'],100);self.assertEqual(book['asks'][0]['orders'],3)
        raw=self.raw();raw['depth']['sell']=[];raw['sell_quantity']=0
        self.assertEqual(rest_depth(raw)['asks'],[])
        self.assertIsNone(rest_depth({'depth':{'buy':[]}}));self.assertIsNone(rest_depth(self.raw(102,101)))
        raw=self.raw();raw['depth']['buy'][0]['quantity']=-5;self.assertIsNone(rest_depth(raw))
    def test_depth_recovery_even_if_trade_recent_and_valid_book_missing(self):
        self.l.quotes[self.b]={'tradeTime':self.now-1};self.l.focus_stock(self.b)
        self.assertEqual(self.l.recovery_targets(),[self.b])
        # REST can refresh pending orders even without a valid trade payload.
        with patch.object(self.l,'rest_quotes',return_value={'BSE_EQ':{'2':self.raw()}}):self.l.recover_quotes([self.b])
        book=self.l.request_depth(2,'BSE_EQ');self.assertEqual(book['source'],'rest');self.assertEqual(book['status'],'updated');self.assertEqual(book['totalSellQty'],200)
        self.assertEqual(self.l.quotes[self.b]['tradeTime'],self.now-1);self.assertEqual(self.l.recovery_targets(),[])
    def test_unchanged_book_confirmed_independently(self):
        self.wsbook(self.b,self.now-30);self.l.recover_book(self.b,self.raw(),self.now-1,self.now)
        book=self.l.request_depth(2,'BSE_EQ');self.assertEqual(book['status'],'quiet');self.assertEqual(book['levels'],5);self.assertEqual(self.l.books[self.b]['bidTime'],self.now-30)
        self.l.focus_stock(self.b);self.assertEqual(self.l.book_resubscribe_due([self.b]),[])
    def test_rest_cannot_override_newer_ws_book(self):
        self.wsbook(self.b,self.now,raw=self.raw(99,100));self.l.recover_book(self.b,self.raw(),self.now-1,self.now)
        self.assertNotIn(self.b,self.l.rest_books);self.assertEqual(self.l.request_depth(2,'BSE_EQ')['bids'][0]['price'],99)
    def test_deep_fresh_preferred_stale_fallback_then_fresh_again(self):
        self.wsbook(self.n,self.now-25,20);self.l.recover_book(self.n,self.raw(98,99),self.now-1,self.now)
        book=self.l.request_depth(1);self.assertEqual(book['levels'],5);self.assertEqual(book['bids'][0]['price'],98)
        self.wsbook(self.n,self.now,20);self.assertEqual(self.l.request_depth(1)['levels'],20)
    def test_resubscription_cooldown_and_focus(self):
        self.wsbook(self.n,self.now-40,20);self.wsbook(self.b,self.now-40)
        self.l.focus_stock(self.n);self.assertEqual(self.l.book_resubscribe_due([self.n],True),[self.n]);self.assertEqual(self.l.book_resubscribe_due([self.n],True),[])
        self.assertEqual(self.l.book_resubscribe_due([self.b]),[]);self.l.focus_stock(self.b);self.assertEqual(self.l.book_resubscribe_due([self.b]),[self.b]);self.assertEqual(self.l.book_resubscribe_due([self.b]),[])
        with patch('dhan_live.session_open',return_value=False):self.assertEqual(self.l.book_resubscribe_due([self.n,self.b]),[])
    def test_failed_recovery_keeps_old_book_delayed(self):
        self.wsbook(self.b,self.now-40)
        with patch.object(self.l,'rest_quotes',side_effect=OSError):self.l.recover_quotes([self.b])
        book=self.l.request_depth(2,'BSE_EQ');self.assertEqual(book['status'],'delayed');self.assertEqual(book['source'],'websocket')
