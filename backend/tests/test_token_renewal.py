import base64
import json
import tempfile
import time
import unittest
from io import BytesIO
from pathlib import Path
from unittest.mock import Mock, patch

from token_renewal import TokenRenewal, expires_at


def token(expiry):
    payload = base64.urlsafe_b64encode(json.dumps({'exp': expiry}).encode()).decode().rstrip('=')
    return f'header.{payload}.signature'


class TokenRenewalTests(unittest.TestCase):
    def test_restore_uses_newer_private_token_for_same_client(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'dhan-token.json'
            renewal = TokenRenewal(path, 'client')
            seed = token(time.time() + 300)
            replacement = token(time.time() + 800)
            renewal.save(replacement)
            self.assertEqual(path.stat().st_mode & 0o777, 0o600)
            self.assertEqual(renewal.restore(seed), replacement)
            self.assertEqual(renewal.restore('expired'), replacement)
            self.assertEqual(TokenRenewal(path, 'other').restore(seed), seed)
            self.assertEqual(renewal.restore(token(time.time() + 900)) != replacement, True)
            self.assertEqual(expires_at('malformed'), 0)

    def test_renew_calls_dhan_and_rejects_nonrotating_response(self):
        seed = token(time.time() + 300)
        replacement = token(time.time() + 800)
        opener = Mock()
        opener.open.side_effect = [BytesIO(json.dumps({'accessToken': value}).encode())
                                   for value in (replacement, seed)]
        renewal = TokenRenewal('unused', 'client')
        with patch('token_renewal.build_opener', return_value=opener):
            self.assertEqual(renewal.renew(seed, None), replacement)
            request = opener.open.call_args.args[0]
            self.assertEqual(request.full_url, 'https://api.dhan.co/v2/RenewToken')
            self.assertEqual(request.get_header('Access-token'), seed)
            self.assertEqual(request.get_header('Dhanclientid'), 'client')
            with self.assertRaises(ValueError):
                renewal.renew(seed, None)
