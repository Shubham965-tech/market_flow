import io
import json
import unittest
from urllib.error import URLError
from unittest.mock import patch

from fastapi.testclient import TestClient

import app
from dhan_live import Live


class CompanyInfoTests(unittest.TestCase):
    def setUp(self):
        self.feed = Live()
        self.feed.token = 'fixture-token'
        self.feed.client = 'fixture-client'
        self.feed.master = {('NSE_EQ', 14366): {}, ('NSE_EQ', 1234): {}}
        self.client = TestClient(app.app)
        self.addCleanup(self.client.close)
        feed_patch = patch.object(app, 'live', self.feed)
        feed_patch.start()
        self.addCleanup(feed_patch.stop)

    def test_authenticated_request_and_cache_per_stock(self):
        sections = {
            'CO': {'companyName': 'Example Industries'},
            'RATIOS': {'roe': 0},
            'SHP': [{'period': 'Example quarter', 'public': 25.4}],
        }
        with patch('dhan_live.urlopen', side_effect=lambda *args, **kwargs: io.BytesIO(
            json.dumps(sections).encode()
        )) as upstream:
            for sid in (14366, 14366, 1234):
                result = self.client.get('/api/company-info', params={'segment': 'NSE_EQ', 'id': sid})
                self.assertEqual(result.status_code, 200)
                self.assertEqual(result.json(), sections)
            self.assertEqual(upstream.call_count, 2)
            request = upstream.call_args_list[0].args[0]
            self.assertEqual(request.full_url, 'https://api.dhan.co/v2/data/companyinfo')
            self.assertEqual(request.method, 'POST')
            self.assertEqual(request.get_header('Access-token'), 'fixture-token')
            self.assertEqual(request.get_header('Client-id'), 'fixture-client')
            self.assertEqual(json.loads(request.data), {
                'securityId': '14366', 'exchangeSegment': 'NSE_EQ', 'instrument': 'EQUITY',
                'metrics': ['CO', 'RATIOS', 'SHP'], 'dhanClientId': 'fixture-client',
            })

    def test_rejects_out_of_universe_and_missing_credentials(self):
        with patch('dhan_live.urlopen') as upstream:
            self.assertEqual(self.client.get('/api/company-info?segment=BSE_EQ&id=14366').status_code, 404)
            self.assertEqual(self.client.get('/api/company-info?segment=NSE_EQ&id=9999').status_code, 404)
            self.feed.token = ''
            self.assertEqual(self.client.get('/api/company-info?segment=NSE_EQ&id=14366').status_code, 503)
            upstream.assert_not_called()

    def test_provider_failure_can_be_retried_without_exposing_details(self):
        recovered = io.BytesIO(b'{"data":{"companyOverview":{"companyName":"Example"}}}')
        with patch('dhan_live.urlopen', side_effect=[URLError('private upstream detail'), recovered]):
            url = '/api/company-info?segment=NSE_EQ&id=14366'
            failed = self.client.get(url)
            self.assertEqual(failed.status_code, 502)
            self.assertNotIn('private upstream detail', failed.text)
            self.assertEqual(self.client.get(url).json(), {'CO': {'companyName': 'Example'}})
