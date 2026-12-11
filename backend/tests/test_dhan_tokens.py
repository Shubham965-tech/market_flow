import base64
import io
import json
import unittest
from unittest.mock import Mock, patch
from urllib.parse import parse_qs, urlsplit

from dhan_tokens import generate_token, totp
from dhan_live import Live


class TokenTests(unittest.TestCase):
    def test_totp_matches_rfc_vector(self):
        secret = base64.b32encode(b'12345678901234567890').decode()
        self.assertEqual(totp(secret, 59), '287082')

    def test_generation_sends_signed_in_account_parameters_and_checks_expiry(self):
        body = base64.urlsafe_b64encode(b'{"exp":3000}').decode().rstrip('=')
        token = f'header.{body}.signature'
        opener = Mock()
        opener.open.return_value = io.BytesIO(json.dumps(dict(dhanClientId='42', accessToken=token)).encode())
        with patch('dhan_tokens.build_opener', return_value=opener), patch('dhan_tokens.time.time', return_value=59):
            self.assertEqual(generate_token('42', '1234', 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', None), (token, 3000))
        request = opener.open.call_args.args[0]
        self.assertEqual(request.get_method(), 'POST')
        self.assertEqual(parse_qs(urlsplit(request.full_url).query),
                         dict(dhanClientId=['42'], pin=['1234'], totp=['287082']))

    def test_rotation_replaces_the_token_without_restarting_workers(self):
        feed = Live()
        def wait(_):
            if feed.token == 'second':
                feed.stop.set()
        with patch('dhan_live.generate_token', side_effect=[('first', 2000), ('second', 3000)]), \
             patch('dhan_live.time.time', return_value=100), patch('dhan_live.tls'), \
             patch.object(feed.stop, 'wait', side_effect=wait), patch('dhan_live.threading.Thread') as worker:
            feed.token_loop('pin', 'secret')
        self.assertEqual(feed.token, 'second')
        self.assertEqual(feed.url().count('token=second'), 1)
        worker.assert_called_once()
