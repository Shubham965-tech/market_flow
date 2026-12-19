import struct, unittest
from datetime import datetime
from unittest.mock import patch
from dhan_live import Live, quote_frames, parse_quote, intraday_quote_close
from last_session import percent_change, quote_change
from market import IST

class CloseTests(unittest.TestCase):
    def setUp(self):
        self.live=Live();self.key=('NSE_EQ',1333)
        self.live.master={self.key:dict(id='x',symbol='TEST',exchangeSegment='NSE_EQ',securityId=1333,venue='N',equity=True)}
        self.now=datetime(2026,12,3,15,5,tzinfo=IST).timestamp()
    def quote(self,t=None,close=99):
        return struct.pack('<BHBi',4,50,1,1333)+struct.pack('<fHIfIIIffff',100,2,int(t or self.now),99,50000,100,200,98,close,102,97)
    def test_quote_without_code6_ranks(self):
        k,q=parse_quote(self.quote());self.assertEqual(q['quoteClose'],99)
        with patch('dhan_live.time.time',return_value=self.now):self.live.ingest(k,q)
        self.live.publish();self.assertEqual(self.live.data['breadth']['Advances'],1)
        self.assertEqual(self.live.status()['quoteCloseUsed'],1)
    def test_code6_authoritative(self):
        with patch('dhan_live.time.time',return_value=self.now):
            self.live.ingest(self.key,parse_quote(self.quote())[1]);self.live.ingest(self.key,{'previousClose':101});self.live.ingest(self.key,parse_quote(self.quote())[1])
        self.live.publish();self.assertEqual(self.live.data['breadth']['Declines'],1)
        self.assertEqual(self.live.stock(*self.key)['previousCloseSource'],'code6')
    def test_postclose_not_baseline(self):
        now=datetime(2026,12,3,15,31,tzinfo=IST).timestamp()
        self.assertIsNone(intraday_quote_close(parse_quote(self.quote())[1],now))
    def test_stacked_frames(self):
        prev=struct.pack('<BHBifi',6,16,1,1333,99.,0)
        packets=list(quote_frames(self.quote()+prev));self.assertEqual([p[0] for p in packets],[4,6])
    def test_invalid_frame(self):
        with self.assertRaises(ValueError):list(quote_frames(self.quote()[:-1]))

    def test_percentage_uses_the_previous_close_as_the_denominator(self):
        self.assertEqual(percent_change(110, 100), 10)
        self.assertEqual(percent_change(90, 100), -10)
        self.assertEqual(percent_change(100, 100), 0)
        self.assertIsNone(percent_change(100, 0))

    def test_closed_snapshot_uses_the_verified_previous_session_close(self):
        quote = dict(price=146.57000732421875, previousClose=146.57, previousCloseSource='restNetChange')
        self.assertIsNone(quote_change(quote, None, market_open=False)['pct'])
        result = quote_change(quote, 147.68, market_open=False)
        self.assertEqual(result['previousClose'], 147.68)
        self.assertEqual(round(result['pct'], 2), -.75)

    def test_current_session_official_close_takes_precedence(self):
        quote = dict(price=105, previousClose=101, previousCloseSource='code6')
        self.assertEqual(quote_change(quote, 100, market_open=False)['previousClose'], 101)
        self.assertEqual(quote_change(quote, 100, market_open=False, stale_code6=True)['previousClose'], 100)
