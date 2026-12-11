import unittest
from datetime import datetime
from unittest.mock import patch

from fastapi.testclient import TestClient

import app
from dhan_live import Live
from market import IST, SECTORS
from sector_flow import SECTOR_FILES


class SectorFlowTests(unittest.TestCase):
    def test_all_displayed_sectors_have_official_membership_sources(self):
        self.assertEqual(set(SECTOR_FILES), {index for _, index, _ in SECTORS})

    def test_sector_flow_includes_unranked_members_with_real_observations(self):
        feed = Live()
        stamp = datetime(2026, 12, 11, 12, 0, tzinfo=IST)
        feed.data = {'stockTimestamp': stamp.isoformat(), 'breadth': {'Total': 3}, 'advances': [], 'declines': []}
        for number, symbol in enumerate(('BANKONE', 'BANKTWO', 'AUTO'), 1):
            key = ('NSE_EQ', number)
            feed.master[key] = {'symbol': symbol, 'isin': f'INE{number:09}'}
            feed.quotes[key] = {'price': 102, 'previousClose': 100, 'tradeTime': int(stamp.timestamp())}
            feed.history_snapshots[key] = [{'t': '2026-12-11T11:59:00+05:30', 'price': 101}]
        feed.quotes['NSE_EQ', 999] = feed.quotes['NSE_EQ', 3]

        with (patch.object(app, 'live', feed), patch.object(feed, 'start'),
              patch.object(app, 'sector_isins', return_value={'INE000000001', 'INE000000002'}),
              TestClient(app.app) as client):
            all_stocks = client.get('/api/flow').json()
            banks = client.get('/api/flow', params={'index': 'NIFTY BANK'}).json()
            self.assertEqual(client.get('/api/flow', params={'index': 'Unknown'}).status_code, 404)

        self.assertEqual({r['symbol'] for r in all_stocks['rows']}, {'BANKONE', 'BANKTWO', 'AUTO'})
        self.assertEqual({r['symbol'] for r in banks['rows']}, {'BANKONE', 'BANKTWO'})
        self.assertEqual(banks['total'], 2)
        self.assertEqual(banks['rows'][0]['points'],
                         [[int(stamp.timestamp()) - 60, 1], [int(stamp.timestamp()), 2]])
