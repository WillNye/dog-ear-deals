"""The Amazon session shared by the Audible and Kindle clients: RSA-signed requests like the source app's `audible`
client, one token refresh per op run, adaptive request pacing and response helpers. Upstream bodies are never
surfaced."""

import asyncio
import time
from collections.abc import Awaitable, Callable
from datetime import UTC, datetime
from typing import Any

import httpx

from dogear_proxy.http_client import HttpClient
from dogear_proxy.retailers.amazon.auth import ensure_fresh, sign_request
from dogear_proxy.retailers.amazon.locales import AMAZON_LOCALES
from dogear_proxy.schemas import AmazonTokens
from dogear_proxy.stream import OpError

AMAZON_DEFAULT_HEADERS = {"Accept": "application/json", "Accept-Charset": "utf-8", "Content-Type": "application/json"}

# Adaptive pacing (kindle.py:12-18, commit 1bb8a2b; the pacer is shared, `retailers.pacing`): request starts are
# spaced by an interval that doubles on each 429/503 up to 16 s and eases back ×0.9 on success; 4 attempts per request.
THROTTLED = frozenset({429, 503})
REJECTED = frozenset({401, 403})

# Client-facing messages: fixed text, never input or upstream values.
AMAZON_UNAVAILABLE = "Amazon is unavailable"
AMAZON_UNEXPECTED = "Amazon returned an unexpected response"
AMAZON_EXPIRED = "Amazon session expired"
AMAZON_THROTTLING = "Amazon is throttling requests"


def audible_host(domain: str) -> str:
    return f"api.audible.{domain}"


def kindle_host(domain: str) -> str:
    return f"read.amazon.{domain}"


def _now_ms() -> int:
    return int(time.time() * 1000)


class AmazonSession:
    """The op's Amazon tokens. A refresh hands the new tokens to `on_refresh` (which emits them) before any further
    request. At most one refresh per op run: a rejection after it is `auth_expired`.

    Concurrent requests share the session. `generation` counts applied refreshes: a caller reads it before each
    request and passes it to `refresh_after_rejection`, so when several in-flight requests are rejected at once only
    the first refreshes and the others just retry with the new tokens."""

    def __init__(
        self,
        http: HttpClient,
        tokens: AmazonTokens,
        on_refresh: Callable[[AmazonTokens], Awaitable[None]],
        now_ms: Callable[[], int] = _now_ms,
    ) -> None:
        self.http = http
        self.tokens = tokens
        self.domain = AMAZON_LOCALES[tokens.locale].domain
        self._on_refresh = on_refresh
        self._now_ms = now_ms
        self._refreshed = False
        self._lock = asyncio.Lock()
        self.generation = 0

    async def start(self) -> None:
        """Refresh up front when the access token expires within five minutes (the source app's `set_auth`)."""
        await self._apply(await ensure_fresh(self.http, self.tokens, self._now_ms()))

    async def refresh_after_rejection(self, status: int, generation: int) -> None:
        """Called on a 401/403 with the `generation` read before the rejected request. If a refresh was applied since,
        return at once (the caller retries with the new tokens). Otherwise refresh, unless this run already refreshed:
        then the session is `auth_expired`."""
        async with self._lock:
            if generation != self.generation:
                return
            if self._refreshed:
                raise OpError("auth_expired", AMAZON_EXPIRED, upstream_status=status)
            stale = self.tokens.model_copy(update={"access_token_expires_ms": 0})
            await self._apply(await ensure_fresh(self.http, stale, self._now_ms()))

    async def _apply(self, fresh: AmazonTokens | None) -> None:
        if fresh is None:
            return
        self._refreshed = True
        # The tokens line goes out before any request can use the new tokens: until it is queued, concurrent requests
        # sign with the old ones (a rejection then waits on the lock and retries with the new generation).
        await self._on_refresh(fresh)
        self.tokens = fresh
        self.generation += 1

    async def signed_get(self, url: str, params: dict[str, Any], extra_headers: dict[str, str]) -> httpx.Response:
        """One signed GET. The signature covers the exact path and query that is sent."""
        full = httpx.URL(url, params=params)
        now = datetime.now(UTC).replace(tzinfo=None)
        signed = sign_request(
            "GET", full.raw_path.decode("ascii"), "", self.tokens.adp_token, self.tokens.device_private_key, now
        )
        try:
            return await self.http.request(
                "GET", str(full), headers={**AMAZON_DEFAULT_HEADERS, **signed, **extra_headers}
            )
        except httpx.HTTPError as exc:
            raise OpError("upstream_error", AMAZON_UNAVAILABLE, retryable=True) from exc


def raise_unless_ok(resp: httpx.Response) -> None:
    if resp.status_code != 200:
        raise OpError("upstream_error", AMAZON_UNAVAILABLE, retryable=True, upstream_status=resp.status_code)


def json_object(resp: httpx.Response) -> dict[str, Any]:
    try:
        body = resp.json()
    except ValueError as exc:
        raise OpError("upstream_error", AMAZON_UNEXPECTED) from exc
    if not isinstance(body, dict):
        raise OpError("upstream_error", AMAZON_UNEXPECTED)
    return body


def json_list(body: dict[str, Any], key: str) -> list[Any]:
    value = body.get(key)
    if value is None:
        return []
    if not isinstance(value, list):
        raise OpError("upstream_error", AMAZON_UNEXPECTED)
    return value
