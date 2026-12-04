import sys, tempfile, unittest
from datetime import datetime,timedelta
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from history import ObservationStore,epoch,thin,IST
from analytics import calculate

class AnalyticsTest(unittest.TestCase):
    def setUp(self):
        self.start=datetime(2026,12,2,9,15,tzinfo=IST)
        # 5 minutes at 100 shares/min, then 1 minute at 300 shares/min.
        self.points=[dict(t=(self.start+timedelta(minutes=i)).isoformat(),price=100+i,volume=1000+100*i+(200 if i==6 else 0)) for i in range(7)]
        self.row=dict(id='B:123',timestamp=self.points[-1]['t'],price=106,value=10_000_000,high=107,low=95)
        self.latest=epoch(self.row['timestamp'])
    def test_actual_time_windows(self):
        a=calculate(self.row,self.points,self.latest)
        self.assertAlmostEqual(a['momentum'],(106/101-1)*100)
        self.assertEqual(a['momentumSeconds'],300)
        self.assertAlmostEqual(a['surge'],3)
        self.assertEqual(a['volumeRate'],300)
        self.assertEqual(a['baselineRate'],100)
        self.assertAlmostEqual(a['rangePosition'],11/12)
    def test_warmup_and_invalid_range(self):
        a=calculate(dict(self.row,high=106,low=106),self.points[-1:],self.latest)
        self.assertIsNone(a['momentum']); self.assertIsNone(a['surge']); self.assertIsNone(a['rangePosition'])
        a=calculate(self.row,self.points,self.latest+181)
        self.assertIsNone(a['momentum']); self.assertIsNone(a['surge'])
    def test_reset(self):
        points=[dict(p) for p in self.points]; points[4]['volume']=100
        self.assertIsNone(calculate(self.row,points,self.latest)['surge'])
    def test_time_not_number_of_ticks(self):
        points=self.points[-3:]; self.assertIsNone(calculate(self.row,points,self.latest)['momentum'])
    def test_persistent_history(self):
        with tempfile.TemporaryDirectory() as d:
            db=Path(d)/'history.sqlite3'
            h=ObservationStore(db); h.start(self.start.date())
            for p in self.points:h.record([dict(self.row,timestamp=p['t'],price=p['price'],volume=p['volume'])])
            h.record([dict(self.row,timestamp=self.points[-1]['t'],price=106,volume=self.points[-1]['volume'])]);h.close()
            h=ObservationStore(db);h.start(self.start.date());self.assertEqual(h.series('B:123'),self.points)
            self.assertAlmostEqual(calculate(self.row,list(h.recent['B:123']),self.latest)['surge'],3)
            h.start(self.start.date()+timedelta(days=1)); self.assertEqual(h.series('B:123'),[]);h.close()
    def test_thinning_preserves_observations(self):
        points=[dict(t=(self.start+timedelta(seconds=i)).isoformat(),price=100+((i*17)%31),volume=i) for i in range(700)]
        result=thin(points);self.assertLessEqual(len(result),180);self.assertEqual(result[0],points[0]);self.assertEqual(result[-1],points[-1]);self.assertTrue(all(p in points for p in result));self.assertEqual(result,sorted(result,key=lambda p:p['t']))
