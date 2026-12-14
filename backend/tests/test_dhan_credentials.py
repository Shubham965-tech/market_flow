import io
import json
import os
import unittest
from datetime import datetime, timezone
from urllib.error import HTTPError
from urllib.parse import parse_qs, urlsplit
from unittest.mock import Mock, patch

from websocket import ABNF

from dhan_credentials import Credentials, DEFAULT_TOKEN_URL, ProfnittTokens
from dhan_live import FeedDisconnect, Live, dhan_auth_error
from market import IST


class DhanCredentialsTests(unittest.TestCase):
    def setUp(self):
        env = patch.dict(os.environ, {'DHAN_ACCESS_TOKEN': '', 'DHAN_CLIENT_ID': '',
                                     'PROFNITT_API_KEY': 'project-fixture', 'PROFNITT_TOKEN_URL': DEFAULT_TOKEN_URL})
        env.start()
        self.addCleanup(env.stop)
        clock = patch('dhan_credentials.time.time')
        self.clock = clock.start()
        self.addCleanup(clock.stop)
        self.now = datetime(2026, 12, 14, 7, 10, tzinfo=IST).timestamp()
        self.clock.return_value = self.now
        self.live = Live()
        self.service = self.live.token_service
        self.token = Credentials('example-client', 'first-token', self.now + 86_000)
        self.next_token = Credentials('second-client', 'second-token', self.now + 86_400)

    def response(self, credentials):
        return io.BytesIO(json.dumps({
            'clientId': credentials.client, 'accessToken': credentials.token,
            'expiresAt': datetime.fromtimestamp(credentials.expires, timezone.utc).isoformat(),
        }).encode())

    def test_get_and_daily_check_with_manual_transition(self):
        self.live.client, self.live.token = 'old-client', 'old-manual'
        self.assertEqual(self.live.credentials().token, 'old-manual')
        with patch.object(self.service.opener, 'open', side_effect=[
            self.response(self.token), self.response(self.next_token),
        ]) as open_request:
            self.assertEqual(self.service.refresh(), self.token)
            request = open_request.call_args.args[0]
            self.assertEqual(request.full_url, DEFAULT_TOKEN_URL)
            self.assertEqual(request.get_method(), 'GET')
            self.assertEqual(request.unredirected_hdrs['X-api-key'], 'project-fixture')
            self.clock.return_value = self.now + 1199
            self.assertEqual(self.service.refresh(), self.token)
            open_request.assert_called_once()
            self.clock.return_value = self.now + 1200
            self.assertEqual(self.service.refresh(), self.next_token)
        status = self.live.status()
        self.assertEqual(status['credentialSource'], 'profnitt')
        self.assertEqual(status['tokenServiceStatus'], 'Active')
        self.assertNotIn(self.next_token.token, json.dumps(status))
        self.clock.return_value = self.next_token.expires + 1
        self.assertIsNone(self.live.credentials())

    def test_503_keeps_valid_token_and_waits_before_trying_again(self):
        self.service.active = self.token
        error = HTTPError(DEFAULT_TOKEN_URL, 503, 'retry', {'Retry-After': '25'}, io.BytesIO())
        with patch.object(self.service.opener, 'open', side_effect=[error, self.response(self.next_token)]) as request:
            self.assertEqual(self.service.refresh(rejected=self.token), self.token)
            self.assertEqual(self.service.status, 'Token service HTTP 503')
            self.clock.return_value = self.now + 24
            self.assertEqual(self.service.refresh(rejected=self.token), self.token)
            request.assert_called_once()
            self.clock.return_value = self.now + 25
            self.assertEqual(self.service.refresh(), self.next_token)
            self.assertEqual(request.call_count, 2)

    def test_rest_auth_failure_retries_with_one_consistent_new_pair(self):
        self.service.active = self.token
        error = HTTPError('https://api.dhan.co', 400, 'Bad Request', {},
                          io.BytesIO(b'{"errorCode":"DH-906","errorMessage":"Invalid Token"}'))
        with (patch.object(self.service.opener, 'open', return_value=self.response(self.next_token)) as token_request,
              patch('dhan_live.urlopen', side_effect=[error, io.BytesIO(b'{"status":"success","data":{}}')]) as dhan_request,
              patch.object(self.live.stop, 'wait', return_value=False) as wait):
            self.assertEqual(self.live.rest_quotes([('NSE_EQ', 1333)]), {})
        token_request.assert_called_once()
        first, second = (call.args[0] for call in dhan_request.call_args_list)
        self.assertEqual((first.get_header('Client-id'), first.get_header('Access-token')),
                         (self.token.client, self.token.token))
        self.assertEqual((second.get_header('Client-id'), second.get_header('Access-token')),
                         (self.next_token.client, self.next_token.token))
        self.assertGreater(wait.call_args.args[0], .9)
        self.assertFalse(dhan_auth_error(FeedDisconnect(805)))

    def test_quote_and_depth_resubscribe_after_rotation(self):
        key = ('NSE_EQ', 1333)
        for mode, code in (('quote', 17), ('depth', 21)):
            with self.subTest(mode=mode):
                self.live.stop.clear()
                self.service.active = self.token
                first, second = Mock(), Mock()
                first.recv_data.side_effect = self.rotate
                second.recv_data.side_effect = self.end

                def connection(url, **_):
                    credentials = parse_qs(urlsplit(url).query)
                    if credentials['token'] == [self.token.token]:
                        self.assertEqual(credentials['clientId'], [self.token.client])
                        return first
                    self.assertEqual(credentials['token'], [self.next_token.token])
                    self.assertEqual(credentials['clientId'], [self.next_token.client])
                    first.close.assert_called_once()
                    return second

                with (patch('websocket.create_connection', side_effect=connection) as connect,
                      patch.object(self.live, 'depth_targets', return_value={key})):
                    if mode == 'quote':
                        self.live.quote_loop([key])
                    else:
                        self.live.depth_loop()
                self.assertEqual(connect.call_count, 2)
                for socket in (first, second):
                    payload = json.loads(socket.send.call_args.args[0])
                    self.assertEqual(payload['RequestCode'], code)
                    self.assertEqual(payload['InstrumentList'][0]['SecurityId'], '1333')

    def rotate(self, **_):
        self.service.active = self.next_token
        return ABNF.OPCODE_PING, b''

    def end(self, **_):
        self.live.stop.set()
        return ABNF.OPCODE_PING, b''
