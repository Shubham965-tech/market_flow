"""Dhan Web token rotation using a private Upstash Redis record."""
import base64
import json
import math
import os
import re
import sys
import time
from urllib.error import HTTPError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

RENEW_AFTER = 12 * 60 * 60


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


class TokenRequestError(Exception):
    """An HTTP failure safe to show in workflow logs."""

    def __init__(self, service, error):
        detail = f'{service} returned HTTP {error.code}'
        if service.startswith('Dhan '):
            try:
                code = json.loads(error.read(4096)).get('errorCode')
            except (OSError, ValueError, AttributeError):
                code = None
            if isinstance(code, str) and re.fullmatch(r'DH-\d{3}', code):
                detail += f' ({code})'
        super().__init__(detail)


class TokenInputError(ValueError):
    """A configuration problem whose message contains no credential values."""


def request_json(url, headers, data=None):
    opener = build_opener(NoRedirect())
    with opener.open(Request(url, data=data, headers=headers), timeout=10) as response:
        return json.load(response)


def claims(token):
    if not isinstance(token, str) or not re.fullmatch(r'[\w-]+\.[\w-]+\.[\w-]+', token, flags=re.ASCII):
        raise TokenInputError('The Dhan token must be the raw three-part JWT, without quotes or a header prefix')
    part = token.split('.')[1]
    try:
        payload = json.loads(base64.urlsafe_b64decode(part + '=' * (-len(part) % 4)))
    except (TypeError, ValueError):
        raise TokenInputError('The Dhan token has an unreadable JWT payload') from None
    if not isinstance(payload, dict):
        raise TokenInputError('The Dhan token has an unreadable JWT payload')
    return payload


def expiry(token):
    try:
        value = float(claims(token)['exp'])
    except TokenInputError:
        raise
    except (KeyError, TypeError, ValueError, OverflowError):
        raise TokenInputError('The Dhan token is missing a valid expiry') from None
    if not math.isfinite(value):
        raise TokenInputError('The Dhan token is missing a valid expiry')
    return value


class TokenStore:
    def __init__(self, url, secret, client):
        parsed = urlsplit(url)
        if parsed.scheme != 'https' or not (parsed.hostname or '').endswith('.upstash.io') or parsed.username:
            raise ValueError('Invalid Upstash REST URL')
        self.url = url.rstrip('/')
        self.secret = secret
        self.client = client
        self.key = f'market-flow:dhan-token:{client}'

    def redis(self, command):
        try:
            reply = request_json(self.url, {'Authorization': f'Bearer {self.secret}',
                                 'Content-Type': 'application/json'}, json.dumps(command).encode())
        except HTTPError as exc:
            raise TokenRequestError(f'Upstash {command[0]}', exc) from None
        if 'error' in reply:
            raise RuntimeError('Token storage request failed')
        return reply['result']

    def read(self):
        data = self.redis(['GET', self.key])
        return json.loads(data) if data else None

    def replace(self, token, renewed_at):
        value = json.dumps({'token': token, 'renewedAt': renewed_at})
        if self.redis(['SET', self.key, value]) != 'OK':
            raise RuntimeError('Token storage write failed')

    def active_token(self, now):
        record = self.read()
        return record['token'] if record and expiry(record['token']) > now else None

    def seed(self, token, now):
        if not token or expiry(token) <= now:
            raise TokenInputError('The seed token is missing or expired. Set a fresh DHAN_WEB_SEED_TOKEN')
        client_claim = claims(token).get('dhanClientId')
        if client_claim is not None and str(client_claim) != self.client:
            raise TokenInputError('The Dhan seed token does not match the configured DHAN_CLIENT_ID')
        try:
            profile = request_json('https://api.dhan.co/v2/profile', {'access-token': token})
        except HTTPError as profile_error:
            profile_result = TokenRequestError('Dhan profile', profile_error)
            if profile_error.code not in (400, 401, 403) or client_claim is None:
                raise profile_result from None
            # Check access through the same read-only route as the market backend.
            try:
                feed = request_json('https://api.dhan.co/v2/marketfeed/quote',
                                    {'access-token': token, 'client-id': self.client,
                                     'Content-Type': 'application/json'}, b'{"NSE_EQ":[1333]}')
            except HTTPError as quote_error:
                raise TokenInputError(f'{profile_result}. {TokenRequestError("Dhan quote check", quote_error)}') from None
            if feed.get('status') != 'success':
                raise TokenInputError(f'{profile_result}. Dhan quote check did not confirm market data access')
        else:
            if str(profile.get('dhanClientId')) != self.client:
                raise TokenInputError('Dhan profile did not match the configured DHAN_CLIENT_ID')
        # Give a newly seeded token the normal renewal interval, or renew
        # sooner when it already has less than half a day left.
        clock_start = min(now, expiry(token) - 2 * RENEW_AFTER)
        self.replace(token, clock_start)

    def renew_if_due(self, now, seed=None, *, reseed=False):
        record = None if reseed else self.read()
        if record is None:
            self.seed(seed, now)
            return 'seeded'
        if now - record['renewedAt'] < RENEW_AFTER and expiry(record['token']) > now:
            return False
        current = record['token']
        if not current or expiry(current) <= now:
            raise ValueError('A fresh Dhan Web token is required')
        try:
            data = request_json('https://api.dhan.co/v2/RenewToken',
                                {'access-token': current, 'dhanClientId': self.client})
        except HTTPError as exc:
            raise TokenRequestError('Dhan RenewToken', exc) from None
        token = data['accessToken']
        if str(data.get('dhanClientId', self.client)) != self.client or expiry(token) <= expiry(current):
            raise ValueError('Dhan returned an invalid replacement')
        self.replace(token, now)
        return True


def configured_token_store(client):
    url = os.getenv('UPSTASH_REDIS_REST_URL')
    secret = os.getenv('UPSTASH_REDIS_REST_TOKEN')
    if not url and not secret:
        return None
    if not url or not secret or not client:
        raise ValueError('Incomplete token store configuration')
    return TokenStore(url, secret, client)


if __name__ == '__main__':
    try:
        store = configured_token_store(os.environ['DHAN_CLIENT_ID'])
        if store is None:
            raise ValueError('Missing token store')
        replaced = store.renew_if_due(time.time(), os.getenv('DHAN_WEB_SEED_TOKEN'),
                                     reseed='--reseed' in sys.argv)
        if replaced == 'seeded':
            print('Dhan seed token verified and stored.')
        else:
            print('Dhan token replaced.' if replaced else 'Dhan token renewal is not due yet.')
    except (TokenRequestError, TokenInputError) as exc:
        print(f'Dhan renewal failed: {exc}.', file=sys.stderr)
        sys.exit(1)
    except Exception as exc:
        print(f'Dhan renewal failed ({type(exc).__name__}). Check credentials and token expiry.', file=sys.stderr)
        sys.exit(1)
