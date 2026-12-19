import tempfile, unittest, time
from pathlib import Path
from unittest.mock import patch
from fastapi.testclient import TestClient
import app
from universe import parse_constituents, restrict_master, fingerprint, load_constituents
from dhan_live import Live, read_master
from last_session import write_snapshot

class Nifty500Tests(unittest.TestCase):
    def members(self, *, sectors=None):
        return parse_constituents(
            'Company Name,Industry,Symbol,Series,ISIN Code\n'
            + '\n'.join(f'Test {i},Test,S{i},EQ,INE{i:09d}' for i in range(500)),
            sectors=sectors,
        )
    def row(self,seg,sid,sym,series='EQ',isin=None):
        return dict(id=f'{seg}:{sid}',exchangeSegment=seg,securityId=sid,symbol=sym,equity=seg!='IDX_I',series=series,isin=isin)
    def test_membership_parser(self):
        rows=self.members();self.assertEqual(len(rows),500)
        self.assertEqual(fingerprint(rows),fingerprint(dict(reversed(list(rows.items())))))
        with self.assertRaises(ValueError):parse_constituents('Symbol,Series,ISIN Code\nX,EQ,INE000000001')
        with self.assertRaises(ValueError):parse_constituents('<html>blocked</html>')
    def test_restrict_master(self):
        rows=self.members(); master={}
        for i in range(500):master['NSE_EQ',i+1]=self.row('NSE_EQ',i+1,f'S{i}')
        for seg,sid,sym,series in [('NSE_EQ',800,'NONMEMBER','EQ'),('BSE_EQ',801,'S0','EQ'),('NSE_EQ',802,'S1','BE'),('IDX_I',803,'NIFTY 50','')]:master[seg,sid]=self.row(seg,sid,sym,series)
        filtered,missing=restrict_master(master,rows)
        self.assertEqual(len(filtered),501);self.assertEqual(missing,[]);self.assertNotIn(('BSE_EQ',801),filtered);self.assertNotIn(('NSE_EQ',802),filtered);self.assertIn(('IDX_I',803),filtered)
        self.assertEqual(filtered['NSE_EQ',1]['isin'],rows['S0','EQ'])
        del master['NSE_EQ',1];self.assertEqual(restrict_master(master,rows)[1],['S0'])

    def test_reit_series_requires_official_membership(self):
        master = read_master(
            'SEM_EXM_EXCH_ID,SEM_SEGMENT,SEM_SMST_SECURITY_ID,SEM_INSTRUMENT_NAME,SEM_TRADING_SYMBOL,SEM_SERIES\n'
            'NSE,E,1,EQUITY,MEMBER,RR\n'
            'NSE,E,2,EQUITY,OTHER,RR\n'
        )
        eligible, missing = restrict_master(master, {('MEMBER', 'RR'): 'INE000000001'})
        self.assertEqual(set(eligible), {('NSE_EQ', 1)})
        self.assertEqual(missing, [])

    def test_series_mismatch_requires_same_symbol_and_isin(self):
        key = ('NSE_EQ', 1)
        master = {key: self.row(*key, 'MEMBER', 'EQ')}
        members = {('MEMBER', 'BE'): 'INE000000001'}
        self.assertEqual(restrict_master(master, members)[1], ['MEMBER'])
        master[key]['isin'] = 'INE000000002'
        self.assertEqual(restrict_master(master, members)[1], ['MEMBER'])
        master[key]['isin'] = 'INE000000001'
        self.assertEqual(set(restrict_master(master, members)[0]), {key})
        master[key]['symbol'] = 'OTHER'
        self.assertEqual(restrict_master(master, members)[1], ['MEMBER'])

    def test_directory_lists_all_constituents_without_quotes(self):
        members = self.members()
        key = ('NSE_EQ', 1)
        live = Live()
        live.token, live.client = 'fixture-token', 'fixture-client'
        with patch('dhan_live.load_constituents', side_effect=lambda root, context, *, sectors: (self.members(sectors=sectors), {})), \
             patch('dhan_live.load_master', return_value={key: self.row(*key, 'S0')}), \
             patch('dhan_live.enrich_isins'), patch('dhan_live.threading.Thread'), \
             patch.object(live, 'restore_cache'):
            live.run()

        with patch.object(app, 'live', live):
            client = TestClient(app.app)
            self.addCleanup(client.close)
            response = client.get('/api/constituents')

        self.assertEqual(response.status_code, 200)
        stocks = {row['symbol']: row for row in response.json()['stocks']}
        self.assertEqual(set(stocks), {symbol for symbol, _ in members})
        self.assertEqual(stocks['S0']['securityId'], 1)
        self.assertEqual(stocks['S0']['sector'], 'Test')
        self.assertNotIn('securityId', stocks['S1'])
        self.assertEqual(stocks['S1']['sector'], 'Test')
        self.assertEqual(live.quotes, {})

    def test_no_unlisted_ingest_or_rank(self):
        live=Live();live.universe_id='test';live.member_count=500;live.master={('NSE_EQ',1):self.row('NSE_EQ',1,'S0')};live.subscribed_keys=set(live.master)
        for key,p in [(('NSE_EQ',1),102),(('NSE_EQ',2),150),(('BSE_EQ',1),50)]:
            live.ingest(key,{'previousClose':100});live.ingest(key,dict(price=p,tradeTime=int(time.time()),volume=10000,atp=100))
        live.publish();self.assertEqual(live.data['breadth']['Total'],1);self.assertEqual(live.data['universe'],'NIFTY 500');self.assertEqual(len(live.quotes),1)
        self.assertIsNone(live.stock('NSE_EQ',2));self.assertEqual(live.request_depth(2)['status'],'unavailable')

    def test_network_keeps_every_constituent_and_restores_compact_quotes(self):
        live = Live()
        live.universe_id = 'test'
        live.member_count = 500
        for index in range(500):
            key = ('NSE_EQ', index + 1)
            stock = self.row(*key, f'S{index}')
            stock['sector'] = 'Automobile and Auto Components'
            live.master[key] = stock
            live.constituents.append(stock)
            if index < 499:
                price = 110 + index / 100 if index < 200 else 90 - index / 100 if index < 400 else 100
                live.quotes[key] = dict(price=price, previousClose=100, tradeTime=int(time.time()))
        live.publish()
        data = live.data
        stocks = data['advances'] + data['declines'] + data['otherStocks']
        self.assertEqual(len({stock['id'] for stock in stocks}), 500)
        self.assertEqual(len(stocks), 500)
        self.assertEqual(data['breadth'], dict(Advances=200, Declines=200, Unchange=99, Total=499))
        extra = {stock['symbol']: stock for stock in data['otherStocks']}
        self.assertEqual(extra['S480']['pct'], 0)
        self.assertEqual(extra['S480']['sector'], 'Automobile and Auto Components')
        self.assertNotIn('history', extra['S480'])
        self.assertNotIn('pct', extra['S499'])

        with tempfile.TemporaryDirectory() as directory:
            live.cache_path = Path(directory) / 'market.json'
            live.persist()
            live.restore_cache()
            self.assertEqual(live.cached_rows['NSE_EQ', 481]['price'], 100)
            self.assertEqual(live.cached_rows['NSE_EQ', 481]['sector'], 'Automobile and Auto Components')
            self.assertNotIn(('NSE_EQ', 500), live.cached_rows)
            self.assertEqual(live.cached['data']['otherStocks'], data['otherStocks'])

    def test_old_cache_rejected(self):
        with tempfile.TemporaryDirectory() as d:
            live=Live();live.universe_id='new';live.cache_path=Path(d)/'cache.json';live.master={('NSE_EQ',1):self.row('NSE_EQ',1,'S0')}
            obj=dict(version=1,source='DhanHQ',universeId='old',data=dict(stockTimestamp='2026-12-03T15:29:00+05:30',breadth=dict(Total=1),advances=[dict(live.master['NSE_EQ',1],pct=1)],declines=[]))
            write_snapshot(live.cache_path,obj);live.restore_cache();self.assertIsNone(live.cached)
            obj['universeId']='new';write_snapshot(live.cache_path,obj);live.restore_cache();self.assertIsNotNone(live.cached)
    def test_download_failure_no_all_market_fallback(self):
        with tempfile.TemporaryDirectory() as d,patch.dict('os.environ',{'NIFTY500_CSV':''}),patch('universe.urlopen',side_effect=OSError):
            with self.assertRaises(ValueError):load_constituents(d,None)
    def test_incomplete_membership_recovers(self):
        l=Live();l.universe_id='test';l.subscribed_keys={('NSE_EQ',1),('NSE_EQ',2),('IDX_I',3)};l.quotes[('NSE_EQ',1)]={'price':100,'tradeTime':int(time.time())}
        l.connections = 1
        l.last_stock_received = time.time()
        self.assertEqual(set(l.recovery_targets()),{('NSE_EQ',1),('NSE_EQ',2)})
