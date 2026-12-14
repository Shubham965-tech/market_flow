import unittest, time, io, json
from datetime import datetime, timedelta
from unittest.mock import patch
from dhan_live import Live
from market import IST

class RecoveryTest(unittest.TestCase):
    def setUp(self):
        self.live=Live(); self.key=('NSE_EQ',1333)
        self.live.token, self.live.client = 'fixture-token', 'fixture-client'
        self.now=datetime(2026,12,4,12,5,tzinfo=IST).timestamp()
        self.live.master[self.key]=dict(id='D:NSE_EQ:1333',symbol='PACE',exchangeSegment='NSE_EQ',securityId=1333,venue='N',equity=True)
        self.live.subscribed_keys={self.key}; self.live.connections=1
        for target,val in [('dhan_live.time.time',self.now),('dhan_live.session_open',True)]:
            p=patch(target,return_value=val);p.start();self.addCleanup(p.stop)
        self.live.ingest(self.key,dict(previousClose=16.25))
        self.live.ingest(self.key,dict(price=18,tradeTime=int(self.now-2520),volume=100,atp=18))
    def response(self,stamp,price):
        return {'NSE_EQ':{'1333':{'last_trade_time':datetime.fromtimestamp(stamp,IST).strftime('%d/%m/%Y %H:%M:%S'),'last_price':price,'net_change':price-16.25,'volume':200,'average_price':18,'ohlc':{'open':17,'high':19,'low':16}}}}
    def test_stale_opened_stock_is_checked_and_newer_trade_recovered(self):
        self.live.focus_stock(self.key);self.assertEqual(self.live.recovery_targets(),[self.key])
        with patch.object(self.live,'rest_quotes',return_value=self.response(self.now-1,18.5)):
            self.live.recover_quotes([self.key])
        row=self.live.stock(*self.key);self.assertEqual(row['price'],18.5);self.assertEqual(row['tradeTime'],self.now-1);self.assertEqual(self.live.stock_status(self.key,row),'connected');self.assertEqual(len(row['history']),2);self.assertEqual(self.live.recovery_updates,1);self.assertEqual(self.live.recovery_targets(),[])
    def test_same_old_trade_not_faked_and_old_response_cannot_overwrite(self):
        with patch.object(self.live,'rest_quotes',return_value=self.response(self.now-2520,18)):
            self.live.recover_quotes([self.key])
        row=self.live.stock(*self.key);self.assertEqual(row['tradeTime'],self.now-2520);self.assertEqual(self.live.stock_status(self.key,row),'quiet');self.assertEqual(len(row['history']),1)
        self.live.ingest(self.key,dict(price=19,tradeTime=int(self.now-1),volume=300,atp=18))
        with patch.object(self.live,'rest_quotes',return_value=self.response(self.now-10,17)):
            self.live.recover_quotes([self.key])
        self.assertEqual(self.live.stock(*self.key)['price'],19)

    def test_disconnected_feed_refreshes_index_and_unranked_stock_in_one_request(self):
        index = ('IDX_I', 13)
        self.live.master[index] = dict(symbol='NIFTY 50')
        self.live.subscribed_keys.add(index)
        self.live.universe_id = 'test'
        self.live.connections = 0

        with patch('dhan_live.time.monotonic', return_value=100):
            targets = self.live.recovery_targets()
            self.assertCountEqual(targets, [index, self.key])
            feed = self.response(self.now-1, 18.5)
            feed['IDX_I'] = {'13': {
                'last_trade_time': datetime.fromtimestamp(self.now-1, IST).strftime('%d/%m/%Y %H:%M:%S'),
                'last_price': 26000,
                'net_change': 100,
            }}
            with patch.object(self.live, 'rest_quotes', return_value=feed) as request:
                self.live.recover_quotes(targets)
            request.assert_called_once_with(targets)
            self.assertEqual(self.live.recovery_targets(), [])

        self.live.publish()
        benchmark = next(row for row in self.live.data['benchmarks'] if row['index'] == 'NIFTY 50')
        self.assertEqual(benchmark['last'], 26000)
        self.assertEqual(self.live.data['breadth']['Total'], 1)
        self.assertEqual(self.live.index_packets, 0)
        with patch('dhan_live.time.monotonic', return_value=103):
            self.assertCountEqual(self.live.recovery_targets(), [index, self.key])
            self.live.connections = 1
            self.assertEqual(self.live.recovery_targets(), [])
    def test_failed_history_retries_and_does_not_block_cache(self):
        day='2026-12-04';t=int(self.now-120)
        with patch('dhan_live.urlopen',side_effect=OSError):
            self.assertEqual(self.live.candles(*self.key,day)['status'],'unavailable')
        key=(*self.key,day);self.live.history_cache[key]=(time.monotonic()-4,self.live.history_cache[key][1])
        response=io.BytesIO(json.dumps({'timestamp':[t],'open':[18],'high':[19],'low':[17],'close':[18.4]}).encode())
        with patch('dhan_live.urlopen',return_value=response):
            result=self.live.candles(*self.key,day)
        self.assertEqual(result['history'][0]['price'],18.4);self.assertEqual(result['history'][0]['kind'],'minuteClose')
    def test_quote_requests_respect_shared_spacing(self):
        response=lambda:io.BytesIO(b'{"status":"success","data":{}}')
        with patch('dhan_live.urlopen',side_effect=lambda *a,**k:response()),patch.object(self.live.stop,'wait',return_value=False) as wait:
            self.live.rest_quotes([self.key]);self.live.rest_quotes([self.key])
        self.assertGreater(wait.call_args.args[0],.9)

    def test_intraday_candles_preserve_volume_when_available(self):
        times = [self.now-120, self.now-60, self.now]
        response = dict(timestamp=times, open=[18]*3, high=[19]*3, low=[17]*3,
                        close=[18.4]*3, volume=[1200, -1, 500])
        with patch.object(self.live, 'history_request', return_value=response):
            result = self.live.candles(*self.key, '2026-12-04')
        self.assertEqual([bar['volume'] for bar in result['history']], [1200, None])

    def test_range_context_uses_the_last_50_completed_sessions_and_is_cached(self):
        day = datetime(2026, 12, 4, tzinfo=IST)
        times = [(day-timedelta(days=i)).timestamp() for i in range(52)]
        response = dict(timestamp=times, high=[200, *([110]*50), 200], low=[100]*52)
        with patch.object(self.live, 'history_request', return_value=response) as request:
            result = self.live.order_block_context(*self.key, '2026-12-04')
            self.assertEqual(result, {'status':'updated', 'sessions':50, 'averageRange':10})
            self.assertEqual(self.live.order_block_context(*self.key, '2026-12-04'), result)
            request.assert_called_once()

    def test_forming_candle_tracks_live_trades_and_expires_at_minute_boundary(self):
        with patch('dhan_live.time.time', return_value=self.now + 20):
            for second, price in ((1, 18), (2, 18.5), (3, 17.9), (4, 18.3)):
                self.live.ingest(self.key, {'price': price, 'tradeTime': int(self.now + second)})
            candle = self.live.stock(*self.key)['formingCandle']
            self.assertEqual(candle, {'t': '2026-12-04T12:06:00+05:30', 'open': 18,
                                      'high': 18.5, 'low': 17.9, 'close': 18.3})
        with patch('dhan_live.time.time', return_value=self.now + 61):
            self.assertNotIn('formingCandle', self.live.stock(*self.key))
            self.live.ingest(self.key, {'price': 18.7, 'tradeTime': int(self.now + 61)})
            candle = self.live.stock(*self.key)['formingCandle']
            self.assertEqual(candle['open'], 18.7)
            self.assertEqual(candle['t'], '2026-12-04T12:07:00+05:30')
            self.live.connections = 0
            self.assertNotIn('formingCandle', self.live.stock(*self.key))
