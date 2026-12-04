import struct, time, unittest
from dhan_live import Live, parse_quote
from test_depth_v15 import full_packet

class TotalQtyTests(unittest.TestCase):
    def test_full_packet_totals_offsets_and_book(self):
        packet=bytearray(full_packet());struct.pack_into('<II',packet,26,1146319,899838)
        key,fields=parse_quote(packet)
        self.assertEqual(fields['depth5']['totalBuyQty'],899838)
        self.assertEqual(fields['depth5']['totalSellQty'],1146319)
        live=Live();live.master[key]={};live.ingest(key,fields)
        book=live.request_depth(key[1],key[0]);self.assertEqual(book['totalBuyQty'],899838);self.assertEqual(book['totalSellQty'],1146319)
    def test_deep_book_uses_only_contemporaneous_valid_full_totals(self):
        now=time.time();book=dict(bids=[dict(quantity=100)],asks=[dict(quantity=200)],bidTime=now,askTime=now)
        quick=dict(totalBuyQty=500,totalSellQty=600,bidTime=now,askTime=now)
        self.assertEqual(Live.book_totals(book,quick),dict(totalBuyQty=500,totalSellQty=600))
        self.assertEqual(Live.book_totals(book,{**quick,'bidTime':now-6}),{})
        self.assertEqual(Live.book_totals(book,{**quick,'disconnected':True}),{})
        self.assertEqual(Live.book_totals(book,{**quick,'totalBuyQty':99}),{})
        self.assertEqual(Live.book_totals(book),{})
