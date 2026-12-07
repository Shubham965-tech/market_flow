import time
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient

import app
from dhan_live import Live
from order_block_feed import OrderBlockFeed


class OrderBlockFeedTests(unittest.TestCase):
    def test_first_partial_bar_is_skipped_and_gaps_are_preserved(self):
        feed = OrderBlockFeed()
        for timestamp, price in ((121, 98), (181, 100), (200, 103), (213, 97),
                                 (210, 200), (218, 102), (301, 101)):
            feed.record(7, timestamp, price)
        candles, quotes = feed.updates(0, 302)
        self.assertEqual(candles, [(7, [(240, 100, 103, 97, 102)])])
        self.assertEqual(quotes, [(7, 301, 101)])
        self.assertEqual(feed.updates(feed.cursor, 362), ([], []))

    def test_endpoint_refreshes_the_manifest_after_a_reset(self):
        live = Live()
        live.connections = 1
        live.constituents = [{'securityId': 7, 'symbol': 'EXAMPLE'}, {'symbol': 'UNMATCHED'}]
        current = int(time.time())
        first_minute = (current // 60 - 2) * 60
        for timestamp, price in ((first_minute, 100), (first_minute + 60, 101), (current, 102)):
            live.order_blocks.record(7, timestamp, price)

        with patch.object(app, 'live', live), patch.object(live, 'start'), \
                patch('app.session_open', return_value=True), TestClient(app.app) as client:
            first = client.get('/api/order-block-ranking').json()
            self.assertEqual(first['instruments'], [live.constituents[0]])
            self.assertEqual(first['constituentCount'], 2)
            self.assertEqual(first['quotes'], [[7, current, 102]])
            self.assertEqual(len(first['candles'][0][1]), 1)
            query = {'generation': first['generation'], 'after': first['cursor']}
            delta = client.get('/api/order-block-ranking', params=query).json()
            self.assertNotIn('instruments', delta)
            self.assertEqual(delta['candles'], [])
            live.order_blocks = OrderBlockFeed()
            reset = client.get('/api/order-block-ranking', params=query).json()
            self.assertIn('instruments', reset)
            self.assertEqual(reset['quotes'], [])
