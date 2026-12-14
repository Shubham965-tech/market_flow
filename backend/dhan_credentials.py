"""In-memory credentials for the ProfNITT Dhan token service."""
import json
import math
import threading
import time
from dataclasses import dataclass, field
from datetime import datetime, time as clock_time, timedelta, timezone
from email.utils import parsedate_to_datetime
from http.client import HTTPException as HTTPReadError
from urllib.error import HTTPError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

from market import IST

DEFAULT_TOKEN_URL = 'https://tools-website-m58b.vercel.app/api/dhan/token'


@dataclass(frozen=True)
class Credentials:
    client: str = field(repr=False)
    token: str = field(repr=False)
    expires: float | None = field(default=None, compare=False)


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def retry_delay(header, now):
    if header:
        try:
            return max(1, int(header))
        except ValueError:
            try:
                date = parsedate_to_datetime(header)
                if date.tzinfo is None:
                    date = date.replace(tzinfo=timezone.utc)
                return max(1, date.timestamp() - now)
            except (TypeError, ValueError, OverflowError):
                pass
    return 10


def next_refresh(credentials, now):
    local = datetime.fromtimestamp(now, IST)
    morning = datetime.combine(local.date(), clock_time(7, 30), IST)
    if morning <= local:
        morning += timedelta(days=1)
    return max(now + 10, min(credentials.expires - 60, morning.timestamp()))


class ProfnittTokens:
    def __init__(self, key, url):
        self.key = key
        self.url = url
        self.opener = build_opener(NoRedirect())
        self.active = None
        self.status = 'Waiting for token'
        self.refresh_at = 0
        self.retry_at = 0
        self.lock = threading.Lock()

    def current(self):
        credentials = self.active
        return credentials if credentials and credentials.expires > time.time() else None

    def fetch(self):
        target = urlsplit(self.url)
        if target.scheme != 'https' or not target.hostname or target.username or target.password:
            raise ValueError('Invalid token service URL')
        request = Request(self.url, headers={'Accept': 'application/json'})
        request.add_unredirected_header('x-api-key', self.key)
        with self.opener.open(request, timeout=5) as response:
            data = json.loads(response.read(16_384))
        client, token, expiry = (data[key] for key in ('clientId', 'accessToken', 'expiresAt'))
        if not all(isinstance(value, str) and value and not any(c.isspace() for c in value)
                   for value in (client, token, expiry)):
            raise ValueError('Invalid token service response')
        expires = datetime.fromisoformat(expiry.replace('Z', '+00:00'))
        if expires.tzinfo is None or not math.isfinite(expires.timestamp()) or expires.timestamp() <= time.time():
            raise ValueError('Token service returned an invalid expiry')
        return Credentials(client, token, expires.timestamp())

    def refresh(self, rejected=None):
        with self.lock:
            now = time.time()
            current = self.current()
            if current and (rejected is not None and current != rejected
                            or rejected is None and self.status == 'Active' and now < self.refresh_at):
                return current
            if now < self.retry_at:
                return current
            try:
                credentials = self.fetch()
            except HTTPError as exc:
                with exc:
                    delay = (retry_delay(exc.headers.get('Retry-After'), now) if exc.code == 503 and exc.headers
                             else 60 if exc.code == 401 else 10)
                self.status = f'Token service HTTP {exc.code}'
                self.retry_at = time.time() + delay
            except (KeyError, TypeError, ValueError, OSError, HTTPReadError) as exc:
                self.status = f'Token service {type(exc).__name__}'
                self.retry_at = time.time() + 10
            else:
                self.active = credentials
                self.status = 'Active'
                now = time.time()
                self.retry_at = now + 5
                self.refresh_at = next_refresh(credentials, now)
            return self.current()

    def run(self, stop):
        while not stop.is_set():
            self.refresh()
            deadline = max(self.retry_at, self.refresh_at) if self.current() and self.status == 'Active' else self.retry_at
            stop.wait(max(.25, min(60, deadline - time.time())))
