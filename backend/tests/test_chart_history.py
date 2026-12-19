import unittest
from datetime import date, datetime, timedelta
from unittest.mock import patch

from fastapi.testclient import TestClient

import app
from dhan_live import Live
from market import IST


class ChartHistoryTests(unittest.TestCase):
    def setUp(self):
        self.live = Live()
        self.live.master['NSE_EQ', 19585] = {'symbol': 'BSE'}
        self.client = TestClient(app.app)
        self.addCleanup(self.client.close)
        mock = patch.object(app, 'live', self.live)
        mock.start()
        self.addCleanup(mock.stop)
        self.before = date(2025, 12, 19)
        self.stamp = int(datetime(2025, 12, 18, 9, 15, tzinfo=IST).timestamp())

    def response(self):
        # Include a duplicate, a bar at the exclusive page boundary, and invalid OHLC.
        return {'timestamp': [self.stamp, self.stamp, self.stamp + 86400, self.stamp + 3600],
                'open': [100, 100, 110, 100], 'high': [108, 108, 120, 101],
                'low': [95, 95, 105, 94], 'close': [106, 107, 115, 104],
                'volume': [100, 101, 150, 140]}

    def test_native_timeframes_and_non_overlapping_pages(self):
        for interval, provider_interval in [('1m', '1'), ('5m', '5'), ('15m', '15'), ('1H', '60'), ('1D', None)]:
            with self.subTest(interval=interval), patch.object(self.live, 'history_request', return_value=self.response()) as fetch:
                params = {'segment': 'NSE_EQ', 'id': 19585, 'interval': interval, 'before': str(self.before)}
                response = self.client.get('/api/chart-history', params=params)
                self.assertEqual(response.status_code, 200)
                result = response.json()
                endpoint, body = fetch.call_args.args
                self.assertEqual(endpoint, 'historical' if provider_interval is None else 'intraday')
                self.assertEqual(body.get('interval'), provider_interval)
                self.assertEqual(body['toDate'], str(self.before))
                self.assertEqual(body['fromDate'], result['nextBefore'])
                self.assertEqual(result['candles'], [{'time': self.stamp, 'open': 100, 'high': 108,
                                                       'low': 95, 'close': 107, 'volume': 101}])
                self.client.get('/api/chart-history', params=params)
                fetch.assert_called_once()
                params['before'] = result['nextBefore']
                self.client.get('/api/chart-history', params=params)
                _, earlier = fetch.call_args.args
                self.assertEqual(earlier['toDate'], result['nextBefore'])
                if provider_interval:
                    self.assertLessEqual(self.before - date.fromisoformat(result['nextBefore']), timedelta(days=90))

    def test_rejects_invalid_interval_and_unlisted_stock(self):
        with patch.object(self.live, 'history_request') as fetch:
            params = {'segment': 'NSE_EQ', 'id': 19585, 'interval': '2m'}
            self.assertEqual(self.client.get('/api/chart-history', params=params).status_code, 422)
            params = {'segment': 'NSE_EQ', 'id': 99999, 'interval': '1D'}
            self.assertEqual(self.client.get('/api/chart-history', params=params).json()['status'], 'unavailable')
            fetch.assert_not_called()
