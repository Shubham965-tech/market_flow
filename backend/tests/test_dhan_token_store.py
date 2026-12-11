import base64
import io
import json
import unittest
from urllib.error import HTTPError
from unittest.mock import patch

from dhan_token_store import RENEW_AFTER, TokenInputError, TokenRequestError, TokenStore


def token(expiry, **claims):
    data = base64.urlsafe_b64encode(json.dumps({'exp': expiry, **claims}).encode()).decode().rstrip('=')
    return f'header.{data}.signature'


class TokenStoreTests(unittest.TestCase):
    def setUp(self):
        self.store = TokenStore('https://example.upstash.io', 'redis-test-secret', '42')
        self.now = 100_000
        self.current = token(self.now + 3600)

    def test_skips_early_renewal(self):
        with patch.object(self.store, 'read', return_value={'token': self.current, 'renewedAt': self.now}), \
             patch('dhan_token_store.request_json') as request:
            self.assertFalse(self.store.renew_if_due(self.now))
            self.assertEqual(self.store.active_token(self.now), self.current)
            request.assert_not_called()

    def test_replaces_due_token_only_after_success(self):
        record = {'token': self.current, 'renewedAt': self.now - RENEW_AFTER}
        replacement = token(self.now + 86400)
        with patch.object(self.store, 'read', return_value=record), \
             patch.object(self.store, 'replace') as write, \
             patch('dhan_token_store.request_json', return_value={'accessToken': replacement}) as request:
            self.assertTrue(self.store.renew_if_due(self.now))
            request.assert_called_once_with('https://api.dhan.co/v2/RenewToken',
                                           {'access-token': self.current, 'dhanClientId': '42'})
            write.assert_called_once_with(replacement, self.now)
            request.side_effect = OSError
            write.reset_mock()
            with self.assertRaises(OSError):
                self.store.renew_if_due(self.now)
            write.assert_not_called()

    def test_first_run_validates_and_stores_seed_without_attempting_renewal(self):
        seed = token(self.now + 86400)
        with patch.object(self.store, 'read', return_value=None), \
             patch.object(self.store, 'replace') as write, \
             patch('dhan_token_store.request_json', return_value={'dhanClientId': '42'}) as request:
            self.assertEqual(self.store.renew_if_due(self.now, seed), 'seeded')
            request.assert_called_once_with('https://api.dhan.co/v2/profile', {'access-token': seed})
            write.assert_called_once_with(seed, self.now)

    def test_seed_rejects_malformed_or_mismatched_token_before_request(self):
        seed = token(self.now + 86400, dhanClientId='43')
        with patch('dhan_token_store.request_json') as request:
            with self.assertRaisesRegex(TokenInputError, 'raw three-part JWT'):
                self.store.seed(f'"{seed}"', self.now)
            with self.assertRaisesRegex(TokenInputError, 'does not match'):
                self.store.seed(seed, self.now)
            request.assert_not_called()

    def test_matching_seed_may_verify_with_quotes_if_profile_rejects_it(self):
        seed = token(self.now + 86400, dhanClientId='42')
        error = HTTPError('https://api.dhan.co/v2/profile', 400, 'private', {}, io.BytesIO(b'{}'))
        with patch.object(self.store, 'replace') as write, \
             patch('dhan_token_store.request_json', side_effect=[error, {'status': 'success'}]) as request:
            self.store.seed(seed, self.now)
            request.assert_called_with('https://api.dhan.co/v2/marketfeed/quote',
                                       {'access-token': seed, 'client-id': '42', 'Content-Type': 'application/json'},
                                       b'{"NSE_EQ":[1333]}')
            write.assert_called_once_with(seed, self.now)

    def test_http_failures_identify_the_service_without_dumping_the_response(self):
        error = HTTPError('https://example.upstash.io', 401, 'private', {}, None)
        with patch('dhan_token_store.request_json', side_effect=error):
            with self.assertRaisesRegex(TokenRequestError, r'^Upstash GET returned HTTP 401$'):
                self.store.read()
        error = HTTPError('https://api.dhan.co/v2/RenewToken', 401, 'private', {},
                          io.BytesIO(b'{"errorCode":"DH-901","errorMessage":"private"}'))
        with patch.object(self.store, 'read', return_value={'token': self.current, 'renewedAt': self.now - RENEW_AFTER}), \
             patch('dhan_token_store.request_json', side_effect=error):
            with self.assertRaisesRegex(TokenRequestError, r'^Dhan RenewToken returned HTTP 401 \(DH-901\)$'):
                self.store.renew_if_due(self.now, self.current)
