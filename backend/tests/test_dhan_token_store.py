import base64
import json
import unittest
from unittest.mock import patch

from dhan_token_store import RENEW_AFTER, TokenStore


def token(expiry):
    data = base64.urlsafe_b64encode(json.dumps({'exp': expiry}).encode()).decode().rstrip('=')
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
