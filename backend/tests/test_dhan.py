import struct,unittest
from dhan_live import parse_quote,parse_depth,read_master,Live
class DhanTests(unittest.TestCase):
    def test_quote(self):
        raw=struct.pack('<BHBi',4,50,1,1333)+struct.pack('<fHIfIIIffff',100,2,1796285315,99,500,100,200,98,0,102,97)
        key,row=parse_quote(raw);self.assertEqual(key,('NSE_EQ',1333));self.assertEqual(row['volume'],500);self.assertEqual(row['high'],102)
    def test_previous_close(self):
        key,row=parse_quote(struct.pack('<BHBifi',6,16,1,1333,99.,0));self.assertEqual(row['previousClose'],99)
    def test_stacked_depth(self):
        make=lambda code,price:struct.pack('<HBBiI',332,code,1,1333,0)+struct.pack('<dII',price,100,2)*20
        packets=parse_depth(make(41,100)+make(51,101));self.assertEqual([p['side'] for p in packets],['bids','asks']);self.assertEqual(len(packets[0]['levels']),20)
    def test_master(self):
        rows=read_master('SEM_EXM_EXCH_ID,SEM_SEGMENT,SEM_SMST_SECURITY_ID,SEM_INSTRUMENT_NAME,SEM_TRADING_SYMBOL,SEM_SERIES\nNSE,E,1333,EQUITY,HDFCBANK,EQ\nNSE,D,123,FUTSTK,HDFCBANK,\n');self.assertEqual(len(rows),1)
    def test_publish(self):
        l=Live();l.master={('NSE_EQ',1333):dict(id='x',symbol='TEST',exchangeSegment='NSE_EQ',securityId=1333,venue='N',equity=True)};l.ingest(('NSE_EQ',1333),dict(previousClose=99));l.ingest(('NSE_EQ',1333),dict(price=100,tradeTime=1796285315,volume=500,atp=99,high=102,low=97));l.publish();self.assertEqual(l.data['breadth']['Advances'],1);self.assertEqual(l.data['advances'][0]['price'],100)
