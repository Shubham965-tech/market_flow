"""Generate a Dhan access token through the supported PIN/TOTP API."""
import base64
import hashlib
import hmac
import json
import math
import struct
import time
from urllib.parse import urlencode
from urllib.request import HTTPRedirectHandler, HTTPSHandler, Request, build_opener


def totp(secret, now):
    key = ''.join(secret.split()).upper().rstrip('=')
    key = base64.b32decode(key + '=' * (-len(key) % 8))
    if not key:
        raise ValueError('Empty TOTP secret')
    digest = hmac.digest(key, struct.pack('>Q', int(now) // 30), hashlib.sha1)
    offset = digest[-1] & 15
    return f"{(struct.unpack_from('>I', digest, offset)[0] & 0x7fffffff) % 1000000:06d}"


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def generate_token(client, pin, secret, context):
    query = urlencode(dict(dhanClientId=client, pin=pin, totp=totp(secret, time.time())))
    request = Request('https://auth.dhan.co/app/generateAccessToken?' + query,
                      headers={'Accept': 'application/json'}, method='POST')
    opener = build_opener(HTTPSHandler(context=context), NoRedirect())
    with opener.open(request, timeout=10) as response:
        payload = json.load(response)
    token = payload['accessToken']
    if not isinstance(token, str) or not token or str(payload.get('dhanClientId')) != client:
        raise ValueError('Invalid token response')
    part = token.split('.')[1]
    expiry = float(json.loads(base64.urlsafe_b64decode(part + '=' * (-len(part) % 4)))['exp'])
    if not math.isfinite(expiry) or expiry <= time.time() + 900:
        raise ValueError('Invalid token expiry')
    return token, expiry
