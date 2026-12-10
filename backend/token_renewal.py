"""Server-side renewal for access tokens generated in Dhan Web."""
import base64
import json
import math
import os
import tempfile
import time
from pathlib import Path
from urllib.request import HTTPSHandler, HTTPRedirectHandler, Request, build_opener


def expires_at(token):
    try:
        payload = token.split('.')[1]
        expiry = float(json.loads(base64.urlsafe_b64decode(payload + '=' * (-len(payload) % 4)))['exp'])
        return expiry if math.isfinite(expiry) else 0
    except (ValueError, KeyError, IndexError, TypeError):
        return 0


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


class TokenRenewal:
    def __init__(self, path, client):
        self.path = Path(path)
        self.client = client

    def restore(self, seed):
        try:
            with self.path.open() as stream:
                saved = json.load(stream)
            token = saved.get('token')
            if (saved.get('client') == self.client and isinstance(token, str)
                    and expires_at(token) > max(time.time(), expires_at(seed))):
                return token
        except (OSError, ValueError, AttributeError):
            pass
        return seed

    def save(self, token):
        self.path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        fd, temporary = tempfile.mkstemp(dir=self.path.parent)
        try:
            with os.fdopen(fd, 'w') as stream:
                json.dump({'client': self.client, 'token': token}, stream)
                stream.flush()
                os.fsync(stream.fileno())
            os.replace(temporary, self.path)
        finally:
            Path(temporary).unlink(missing_ok=True)

    def renew(self, token, context):
        request = Request('https://api.dhan.co/v2/RenewToken', headers={
            'access-token': token, 'dhanClientId': self.client,
        })
        opener = build_opener(HTTPSHandler(context=context), NoRedirect())
        with opener.open(request, timeout=15) as response:
            result = json.load(response)
        replacement = result.get('accessToken')
        if not isinstance(replacement, str) or expires_at(replacement) <= max(time.time(), expires_at(token)):
            raise ValueError('Dhan did not return a later expiry')
        return replacement
