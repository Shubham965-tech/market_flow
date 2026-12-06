import tempfile, unittest, time
from pathlib import Path
from unittest.mock import patch
from universe import parse_constituents, restrict_master, fingerprint, load_constituents
from dhan_live import Live
from last_session import write_snapshot

class Nifty500Tests(unittest.TestCase):
    def members(self):
        return parse_constituents('Company Name,Industry,Symbol,Series,ISIN Code\n'+'\n'.join(f'Test {i},Test,S{i},EQ,INE{i:09d}' for i in range(500)))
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
    def test_no_unlisted_ingest_or_rank(self):
        live=Live();live.universe_id='test';live.member_count=500;live.master={('NSE_EQ',1):self.row('NSE_EQ',1,'S0')};live.subscribed_keys=set(live.master)
        for key,p in [(('NSE_EQ',1),102),(('NSE_EQ',2),150),(('BSE_EQ',1),50)]:
            live.ingest(key,{'previousClose':100});live.ingest(key,dict(price=p,tradeTime=int(time.time()),volume=10000,atp=100))
        live.publish();self.assertEqual(live.data['breadth']['Total'],1);self.assertEqual(live.data['universe'],'NIFTY 500');self.assertEqual(len(live.quotes),1)
        self.assertIsNone(live.stock('NSE_EQ',2));self.assertEqual(live.request_depth(2)['status'],'unavailable')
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
        self.assertEqual(set(l.recovery_targets()),{('NSE_EQ',1),('NSE_EQ',2)})
