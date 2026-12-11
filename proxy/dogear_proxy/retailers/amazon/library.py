"""Audible and Kindle library pages (retailers inventory §3.5, §3.7), RSA-signed like the source app's `audible`
client. Upstream bodies are never surfaced."""

import math
import time
from collections.abc import Awaitable, Callable
from datetime import UTC, datetime
from typing import Any

import httpx

from dogear_proxy.http_client import HttpClient
from dogear_proxy.retailers import LibraryPage, digits_only
from dogear_proxy.retailers.amazon.auth import ensure_fresh, sign_request
from dogear_proxy.retailers.amazon.locales import AMAZON_LOCALES
from dogear_proxy.schemas import AmazonTokens, LibraryItem
from dogear_proxy.stream import OpError

AMAZON_DEFAULT_HEADERS = {"Accept": "application/json", "Accept-Charset": "utf-8", "Content-Type": "application/json"}

AUDIBLE_PAGE_SIZE = 1000
AUDIBLE_RESPONSE_GROUPS = "contributors, media, product_attrs, product_desc, product_extended_attrs"

KINDLE_UA = "Mozilla/5.0 (Linux; Android 10; Kindle) AppleWebKit/537.3"
KINDLE_PAGE_SIZE = 50
# Kindle pacing (kindle.py:12-18, commit 1bb8a2b): request starts are spaced by an interval that doubles on each
# 429/503 up to 16 s and eases back ×0.9 on success; 4 attempts per request.
KINDLE_MIN_INTERVAL_S = 0.5
KINDLE_MAX_INTERVAL_S = 16.0
KINDLE_ATTEMPTS = 4
_THROTTLED = frozenset({429, 503})
_REJECTED = frozenset({401, 403})

_UNAVAILABLE = "Amazon is unavailable"
_UNEXPECTED = "Amazon returned an unexpected response"
_EXPIRED = "Amazon session expired"
_THROTTLING = "Amazon is throttling requests"


def audible_host(domain: str) -> str:
    return f"api.audible.{domain}"


def kindle_host(domain: str) -> str:
    return f"read.amazon.{domain}"


def _now_ms() -> int:
    return int(time.time() * 1000)


class AmazonSession:
    """The op's Amazon tokens. A refresh hands the new tokens to `on_refresh` (which emits them) before any further
    request. At most one refresh per op run: a rejection after it is `auth_expired`."""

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

    async def start(self) -> None:
        """Refresh up front when the access token expires within five minutes (the source app's `set_auth`)."""
        await self._apply(await ensure_fresh(self.http, self.tokens, self._now_ms()))

    async def refresh_after_rejection(self, status: int) -> None:
        """Called on a 401/403: refresh once, else give up with `auth_expired`."""
        if self._refreshed:
            raise OpError("auth_expired", _EXPIRED, upstream_status=status)
        stale = self.tokens.model_copy(update={"access_token_expires_ms": 0})
        await self._apply(await ensure_fresh(self.http, stale, self._now_ms()))

    async def _apply(self, fresh: AmazonTokens | None) -> None:
        if fresh is None:
            return
        self._refreshed = True
        self.tokens = fresh
        await self._on_refresh(fresh)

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
            raise OpError("upstream_error", _UNAVAILABLE, retryable=True) from exc


def _raise_unless_ok(resp: httpx.Response) -> None:
    if resp.status_code != 200:
        raise OpError("upstream_error", _UNAVAILABLE, retryable=True, upstream_status=resp.status_code)


def _json_object(resp: httpx.Response) -> dict[str, Any]:
    try:
        body = resp.json()
    except ValueError as exc:
        raise OpError("upstream_error", _UNEXPECTED) from exc
    if not isinstance(body, dict):
        raise OpError("upstream_error", _UNEXPECTED)
    return body


def _list(body: dict[str, Any], key: str) -> list[Any]:
    value = body.get(key)
    if value is None:
        return []
    if not isinstance(value, list):
        raise OpError("upstream_error", _UNEXPECTED)
    return value


# --- Audible ------------------------------------------------------------------------------------------------------


def _audible_item(raw: Any) -> LibraryItem | None:
    if not isinstance(raw, dict) or not isinstance(raw.get("title"), str):
        return None
    authors = [a["name"] for a in raw.get("authors") or [] if isinstance(a, dict) and isinstance(a.get("name"), str)]
    images = raw.get("product_images")
    image = images.get("500") if isinstance(images, dict) else None
    return LibraryItem(
        retailer="audible",
        format="audiobook",
        title=raw["title"],
        authors=", ".join(authors),
        ebook_asin=None,
        audiobook_isbn=digits_only(raw.get("isbn")),
        image_url=image if isinstance(image, str) else None,
    )


def _total_count(resp: httpx.Response) -> int | None:
    try:
        return int(resp.headers["total-count"])
    except (KeyError, ValueError):
        return None


async def audible_library_page(session: AmazonSession, page: int) -> LibraryPage[int]:
    """`GET /1.0/library`, 1000 per page from page 1. The page count comes from the `total-count` response header
    (the source app read a `total_results` body field that Audible doesn't send, so it stopped after page 1); without
    the header, a full page means there may be another."""
    url = f"https://{audible_host(session.domain)}/1.0/library"
    params = {"num_results": AUDIBLE_PAGE_SIZE, "page": page, "response_groups": AUDIBLE_RESPONSE_GROUPS}
    while True:
        resp = await session.signed_get(url, params, {})
        if resp.status_code not in _REJECTED:
            break
        await session.refresh_after_rejection(resp.status_code)
    _raise_unless_ok(resp)
    raw_items = _list(_json_object(resp), "items")
    total = _total_count(resp)
    more = page < math.ceil(total / AUDIBLE_PAGE_SIZE) if total is not None else len(raw_items) == AUDIBLE_PAGE_SIZE
    items = [item for raw in raw_items if (item := _audible_item(raw)) is not None]
    return LibraryPage(items=items, next=page + 1, more=more, total=total)


# --- Kindle -------------------------------------------------------------------------------------------------------


class KindlePacer:
    """Spaces request starts (kindle.py `_wait_for_request_slot`); the interval adapts to throttling."""

    def __init__(
        self, clock: Callable[[], float], sleep: Callable[[float], Awaitable[None]], deadline: float = math.inf
    ) -> None:
        self._clock = clock
        self._sleep = sleep
        self._deadline = deadline
        self.interval = KINDLE_MIN_INTERVAL_S
        self._next_at: float | None = None

    async def wait_for_slot(self) -> None:
        """Wait for the next request slot. A wait that would end past the op's deadline is not started: the op
        fails retryably and the client resumes from its last checkpoint in a fresh invocation."""
        if self._next_at is not None:
            delay = self._next_at - self._clock()
            if delay > 0:
                if self._clock() + delay > self._deadline:
                    raise OpError("upstream_error", _THROTTLING, retryable=True)
                await self._sleep(delay)
        self._next_at = self._clock() + self.interval

    def throttled(self) -> None:
        self.interval = min(self.interval * 2, KINDLE_MAX_INTERVAL_S)
        self._next_at = self._clock() + self.interval

    def succeeded(self) -> None:
        self.interval = max(self.interval * 0.9, KINDLE_MIN_INTERVAL_S)


def _kindle_headers(tokens: AmazonTokens) -> dict[str, str]:
    # Without the login cookies Amazon treats the request as anonymous and intermittently 403s (kindle.py:83).
    cookies = {**tokens.website_cookies, "x-access-token": tokens.access_token}
    return {
        "User-Agent": KINDLE_UA,
        "Accept": "application/json, */*",
        "Cookie": "; ".join(f"{k}={v}" for k, v in cookies.items()),
    }


async def _kindle_get(session: AmazonSession, pacer: KindlePacer, url: str, params: dict[str, Any]) -> httpx.Response:
    """A paced GET that backs off on 429/503. Running out of attempts fails the op rather than returning a partial
    library (kindle.py:251: a partial library would surface owned books as deals)."""
    for attempt in range(1, KINDLE_ATTEMPTS + 1):
        await pacer.wait_for_slot()
        resp = await session.signed_get(url, params, _kindle_headers(session.tokens))
        if resp.status_code in _THROTTLED:
            pacer.throttled()
            if attempt == KINDLE_ATTEMPTS:
                raise OpError("upstream_error", _THROTTLING, retryable=True, upstream_status=resp.status_code)
            continue
        pacer.succeeded()
        return resp
    raise AssertionError("unreachable")


def _kindle_item(raw: Any) -> LibraryItem | None:
    if not isinstance(raw, dict) or not isinstance(raw.get("title"), str):
        return None
    authors = raw.get("authors")
    first = authors[0] if isinstance(authors, list) and authors and isinstance(authors[0], str) else ""
    asin = raw.get("asin")
    return LibraryItem(
        retailer="kindle",
        format="ebook",
        title=raw["title"],
        authors=first,  # the source keeps only the first author string (kindle.py get_library)
        ebook_asin=asin if isinstance(asin, str) and asin else None,
        audiobook_isbn=None,
        image_url=None,
    )


async def kindle_library_page(session: AmazonSession, pacer: KindlePacer, token: str) -> LibraryPage[str]:
    """`GET read.amazon/kindle-library/search`, 50 per page; `paginationToken` from the body until it is absent.
    `token` is "" for the first page."""
    url = f"https://{kindle_host(session.domain)}/kindle-library/search"
    params: dict[str, Any] = {
        "query": "",
        "libraryType": "BOOKS",
        "sortType": "recency",
        "resourceType": "EBOOK",
        "querySize": KINDLE_PAGE_SIZE,
    }
    if token:
        params["paginationToken"] = token
    while True:
        resp = await _kindle_get(session, pacer, url, params)
        if resp.status_code not in _REJECTED:
            break
        await session.refresh_after_rejection(resp.status_code)
    _raise_unless_ok(resp)
    body = _json_object(resp)
    items = [item for raw in _list(body, "itemsList") if (item := _kindle_item(raw)) is not None]
    next_token = body.get("paginationToken")
    if next_token is None:
        return LibraryPage(items=items, next="", more=False)
    if isinstance(next_token, bool) or not isinstance(next_token, int | str) or not str(next_token):
        raise OpError("upstream_error", _UNEXPECTED)
    if str(next_token) == token:  # the same token again would loop forever
        raise OpError("upstream_error", _UNEXPECTED)
    return LibraryPage(items=items, next=str(next_token), more=True)
