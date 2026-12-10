import struct, unittest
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
    def test_book_totals_use_only_valid_quantities_in_the_same_snapshot(self):
        book = dict(bids=[dict(quantity=100)], asks=[dict(quantity=200)])
        self.assertEqual(Live.book_totals(book), {})
        self.assertEqual(Live.book_totals({**book, 'totalBuyQty': 99, 'totalSellQty': 600}), {})
        self.assertEqual(Live.book_totals({**book, 'totalBuyQty': 500, 'totalSellQty': 600}),
                         dict(totalBuyQty=500,totalSellQty=600))
