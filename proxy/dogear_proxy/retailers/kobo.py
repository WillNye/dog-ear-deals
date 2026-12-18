"""Kobo device pairing, token refresh, library sync, wishlist and product search, ported from the source app's `kobo.py`. Upstream bodies are never
surfaced. The proxy is stateless: the device identity comes in as args and goes back out in the result."""

import asyncio
import base64
import html
import re
import secrets
import string
import urllib.parse
from collections.abc import Awaitable, Callable, Mapping
from dataclasses import dataclass
from decimal import Decimal, InvalidOperation
from typing import Any, Literal

import httpx

from dogear_proxy.contracts import BookQuery, OutcomeReason, PriceOutcome, WishlistItem, WishlistRetailer
from dogear_proxy.editions import STORE_LANGUAGE, edition_rank_with_language
from dogear_proxy.http_client import HttpClient
from dogear_proxy.matching import matches, searchable_title
from dogear_proxy.money import REGION_CURRENCY, resolve_currency, to_minor
from dogear_proxy.retailers import GiveUp, LibraryPage
from dogear_proxy.retailers.pacing import AdaptivePacer, paced_send
from dogear_proxy.schemas import BookFormat, KoboTokens, LibraryItem, LibraryRetailer, Locale
from dogear_proxy.stream import OpError, OutOfBudget

STORE_HOST = "storeapi.kobo.com"
AUTH_HOST = "auth.kobobooks.com"
KOBO_HOSTS = frozenset({AUTH_HOST, STORE_HOST})
STORE_API = f"https://{STORE_HOST}"
AUTH_BASE = f"https://{AUTH_HOST}"
AFFILIATE = "Kobo"
APP_VERSION = "10.8.2.39915"
# Pair as the Android app (...4000), not an e-reader (...0373): e-reader pairings get no audiobooks from search.
PLATFORM_ID = "00000000-0000-0000-0000-000000004000"
DEVICE_OS = "Android"
DEVICE_OS_VERSION = "34"
USER_AGENT = (
    "Mozilla/5.0 (Linux; U; Android 2.0; en-us;) AppleWebKit/538.1 "
    "(KHTML, like Gecko) Version/4.0 Mobile Safari/538.1 "
    "(Kobo Touch 0373/4.38.23171)"
)

_AUTH_REJECTED = frozenset({401, 403})
_HEADERS = {"User-Agent": USER_AGENT}


@dataclass(frozen=True)
class Activation:
    poll_url: str
    activation_url: str
    code: str
    device_id: str
    serial_number: str


@dataclass(frozen=True)
class PolledUser:
    user_key: str
    user_id: str
    user_email: str


def random_hex(length: int) -> str:
    return "".join(secrets.choice(string.hexdigits) for _ in range(length)).lower()


POLL_PATH = "/ActivateOnWeb/CheckStatus"
"""The legacy activation status endpoint (its query comes from the page)."""

_LOCALE_POLL_PATH = re.compile(r"/[a-z]{2}/[a-z]{2}(-[a-z]{2})?/activateonweb/poll", re.IGNORECASE | re.ASCII)
"""The current one: `/<country>/<language>/activateonweb/poll`, queried with the page's `workflowId`."""

_WORKFLOW_ID_QUERY = re.compile(r"workflowId=[0-9A-Za-z-]{1,64}")


def _is_poll_path_and_query(path: str, query: str) -> bool:
    if path == POLL_PATH:
        return True
    return bool(_LOCALE_POLL_PATH.fullmatch(path) and _WORKFLOW_ID_QUERY.fullmatch(query))


def is_allowed_poll_url(url: str) -> bool:
    """True only for an https URL to Kobo's activation status endpoint (`AUTH_HOST`, the legacy `POLL_PATH` or the
    locale-prefixed `/activateonweb/poll` with only a `workflowId` query; default port, no credentials, no fragment):
    the poll is a POST, so it may reach no other Kobo endpoint."""
    try:
        parsed = urllib.parse.urlparse(url)
        port = parsed.port
    except ValueError:
        return False
    return (
        parsed.scheme == "https"
        and parsed.hostname == AUTH_HOST
        and _is_poll_path_and_query(parsed.path, parsed.query)
        and not parsed.params
        and not parsed.fragment
        and port in (None, 443)
        and parsed.username is None
        and parsed.password is None
    )


def _client_key() -> str:
    return base64.b64encode(PLATFORM_ID.encode()).decode()


def _unavailable(status: int | None = None) -> OpError:
    return OpError("upstream_error", "Kobo is unavailable", retryable=True, upstream_status=status)


def _unexpected() -> OpError:
    return OpError("upstream_error", "Kobo returned an unexpected response", retryable=False)


def _raise_for(status: int, *, auth_message: str) -> None:
    if status in _AUTH_REJECTED:
        raise OpError("auth_expired", auth_message, upstream_status=status)
    if status == 429 or status >= 500:
        raise _unavailable(status)
    raise OpError("upstream_error", "Kobo rejected the request", retryable=False, upstream_status=status)


async def _send(http: HttpClient, method: str, url: str, **kwargs: object) -> httpx.Response:
    try:
        return await http.request(method, url, **kwargs)  # type: ignore[arg-type]
    except httpx.HTTPError as exc:
        raise _unavailable() from exc


async def activate_start(http: HttpClient, device_id: str | None, serial_number: str | None) -> Activation:
    device_id = device_id or random_hex(64)
    serial_number = serial_number or random_hex(32)
    resp = await _send(
        http,
        "GET",
        f"{AUTH_BASE}/ActivateOnWeb",
        params={
            "pwspid": PLATFORM_ID,
            "wsa": AFFILIATE,
            "pwsdid": device_id,
            "pwsav": APP_VERSION,
            "pwsdm": PLATFORM_ID,
            "pwspos": DEVICE_OS,
            "pwspov": DEVICE_OS_VERSION,
        },
        headers=_HEADERS,
    )
    if resp.status_code != 200:
        _raise_for(resp.status_code, auth_message="Kobo activation failed")
    body = resp.text
    poll_match = re.search(r'data-poll-endpoint="([^"]+)"', body)
    start_match = re.search(r"qrcodegenerator/generate\?url=([^\"'&]+)", body)
    code_match = re.search(r"qrcodegenerator/generate.+?%26code%3D(\d+)", body)
    poll_url = f"{AUTH_BASE}{html.unescape(poll_match.group(1))}" if poll_match else ""
    if not (start_match and code_match and is_allowed_poll_url(poll_url)):
        raise OpError("upstream_error", "Kobo changed its activation page", retryable=False)
    return Activation(
        poll_url=poll_url,
        activation_url=urllib.parse.unquote(start_match.group(1)),
        code=code_match.group(1),
        device_id=device_id,
        serial_number=serial_number,
    )


async def poll_activation(http: HttpClient, poll_url: str) -> PolledUser | None:
    """One poll. None means still pending, which (as in the source) includes any non-2xx or unparseable reply."""
    resp = await _send(http, "POST", poll_url, headers=_HEADERS)
    if not resp.is_success:
        return None
    try:
        data = resp.json()
        if data.get("Status") != "Complete":
            return None
        query = urllib.parse.parse_qs(urllib.parse.urlparse(data.get("RedirectUrl", "")).query)
        return PolledUser(user_key=query["userKey"][0], user_id=query["userId"][0], user_email=query["email"][0])
    except (ValueError, AttributeError, TypeError, KeyError):
        return None


async def authenticate_device(http: HttpClient, device_id: str, serial_number: str, user: PolledUser) -> KoboTokens:
    resp = await _send(
        http,
        "POST",
        f"{STORE_API}/v1/auth/device",
        json={
            "AffiliateName": AFFILIATE,
            "AppVersion": APP_VERSION,
            "ClientKey": _client_key(),
            "DeviceId": device_id,
            "PlatformId": PLATFORM_ID,
            "SerialNumber": serial_number,
            "UserKey": user.user_key,
        },
        headers=_HEADERS,
    )
    if resp.status_code != 200:
        _raise_for(resp.status_code, auth_message="Kobo sign-in failed")
    try:
        data = resp.json()
        if data.get("TokenType") != "Bearer":
            raise _unexpected()
        return KoboTokens(
            device_id=device_id,
            serial_number=serial_number,
            access_token=str(data["AccessToken"]),
            refresh_token=data.get("RefreshToken"),
            user_key=str(data.get("UserKey") or user.user_key),
            user_id=user.user_id,
            user_email=user.user_email,
        )
    except (ValueError, AttributeError, TypeError, KeyError) as exc:
        raise _unexpected() from exc


async def refresh_access_token(http: HttpClient, tokens: KoboTokens) -> KoboTokens:
    if not tokens.refresh_token:
        raise OpError("auth_expired", "Kobo session expired")
    resp = await _send(
        http,
        "POST",
        f"{STORE_API}/v1/auth/refresh",
        json={
            "AppVersion": APP_VERSION,
            "ClientKey": _client_key(),
            "PlatformId": PLATFORM_ID,
            "RefreshToken": tokens.refresh_token,
        },
        headers={**_HEADERS, "Authorization": f"Bearer {tokens.access_token}"},
    )
    if resp.status_code != 200:
        _raise_for(resp.status_code, auth_message="Kobo session expired")
    try:
        data = resp.json()
        if data.get("TokenType") != "Bearer":
            raise _unexpected()
        return tokens.model_copy(
            update={
                "access_token": str(data["AccessToken"]),
                "refresh_token": data.get("RefreshToken") or tokens.refresh_token,
            }
        )
    except (ValueError, AttributeError, TypeError, KeyError) as exc:
        raise _unexpected() from exc


SYNC_URL = f"{STORE_API}/v1/library/sync"
SYNC_PARAMS = {"DownloadUrlFilter": "Generic", "PrioritizeRecentReads": "false"}
_EXPIRED = "Kobo session expired"
# Entitlement metadata key -> the library item's retailer and format (KoboEbook / KoboAudiobook).
_ENTITLEMENT_KINDS: tuple[tuple[str, LibraryRetailer, BookFormat], ...] = (
    ("BookMetadata", "kobo_ebook", "ebook"),
    ("AudiobookMetadata", "kobo_audiobook", "audiobook"),
)


def cover_url(image_id: str) -> str:
    """Kobo returns only an ImageId; covers come from a stable CDN template (kobo.py `_kobo_cover_url`)."""
    return f"https://cdn.kobo.com/book-images/{image_id}/image.jpg"


def author_names(contributors: Any) -> list[str]:
    """kobo.py `_author_names`: one comma-separated string, or a list of strings or `{Name|name}` objects."""
    if not contributors:
        return []
    if isinstance(contributors, str):
        return [c.strip() for c in contributors.split(",") if c.strip()]
    names: list[str] = []
    if isinstance(contributors, list):
        for c in contributors:
            if isinstance(c, dict):
                name = c.get("Name") or c.get("name")
                if isinstance(name, str) and name:
                    names.append(name)
            elif isinstance(c, str):
                names.append(c)
    return names


def _product_fields(product: Any) -> dict[str, Any] | None:
    """kobo.py `_book_from_product_dict` without prices: title (required), comma-joined authors (`Contributors`, else
    `ContributorRoles`) and the cover. None when the product has no title."""
    if not isinstance(product, dict) or not isinstance(product.get("Title"), str) or not product["Title"]:
        return None
    image_id = product.get("ImageId")
    return {
        "title": product["Title"],
        "authors": ", ".join(author_names(product.get("Contributors") or product.get("ContributorRoles"))),
        "ebook_asin": None,
        "audiobook_isbn": None,
        "image_url": cover_url(image_id) if isinstance(image_id, str) and image_id else None,
    }


def _is_removed(entitlement: Mapping[str, Any]) -> bool:
    """True when the entitlement's `BookEntitlement` (or any other `*Entitlement` part) says `IsRemoved: true`: the
    book was returned or removed, so it is no longer owned."""
    return any(
        key.endswith("Entitlement") and isinstance(part, dict) and part.get("IsRemoved") is True
        for key, part in entitlement.items()
    )


def _library_items(entry: Any) -> tuple[list[LibraryItem], list[dict[str, str]]]:
    """Owned items, and removed books, from one sync entry. Like the source, only `NewEntitlement` /
    `ChangedEntitlement` entries count (sync also sends e.g. `ChangedProductMetadata`, `ChangedReadingState`), and a
    product needs a `Title`. Like the source, any other entitlement counts as owned whatever its `Accessibility` or
    `OriginCategory` (a preview, a free or Kobo Plus book). Unlike the source, a removed entitlement is never reported
    as owned: it comes back as `{key, title, authors}`, where `key` is the retailer the item would have had
    (`kobo_ebook`/`kobo_audiobook`)."""
    if not isinstance(entry, dict):
        return [], []
    entitlement = entry.get("NewEntitlement") or entry.get("ChangedEntitlement")
    if not isinstance(entitlement, dict):
        return [], []
    removed = _is_removed(entitlement)
    items: list[LibraryItem] = []
    gone: list[dict[str, str]] = []
    for key, retailer, book_format in _ENTITLEMENT_KINDS:
        fields = _product_fields(entitlement.get(key))
        if fields is None:
            continue
        if removed:
            gone.append({"key": retailer, "title": fields["title"], "authors": fields["authors"]})
        else:
            items.append(LibraryItem(retailer=retailer, format=book_format, **fields))
    return items, gone


WISHLIST_PATH = "/v1/user/wishlist"
WISHLIST_PAGE_SIZE = 100
# Wishlist product metadata key -> the item's retailer and format.
_WISHLIST_KINDS: tuple[tuple[str, WishlistRetailer, BookFormat], ...] = (
    ("Book", "kobo_ebook", "ebook"),
    ("Audiobook", "kobo_audiobook", "audiobook"),
)


def _wishlist_items(entry: Any) -> list[WishlistItem]:
    """Up to two items from one wishlist entry: its `ProductMetadata.Book` and `ProductMetadata.Audiobook`. Wishlist
    entries carry no usable price, so none is reported."""
    metadata = entry.get("ProductMetadata") if isinstance(entry, dict) else None
    if not isinstance(metadata, dict):
        return []
    items = []
    for key, retailer, book_format in _WISHLIST_KINDS:
        fields = _product_fields(metadata.get(key))
        if fields is not None:
            items.append(WishlistItem(retailer=retailer, format=book_format, **fields))
    return items


class KoboUnavailable(OpError):
    """A store request that never got an answer (connection or timeout). Uncaught it ends the op like any retryable
    `upstream_error`; a batch op turns it into a per-book `skip`/`unavailable`."""

    def __init__(self) -> None:
        super().__init__("upstream_error", "Kobo is unavailable", retryable=True)


class KoboSyncRejected(OpError):
    """Kobo refused a library sync request with a 4xx that is neither an auth rejection nor a 429. For the first page
    of an incremental sync this likely means the sync token is stale (`kobo.library` then falls back to a full sync);
    anywhere else it ends the op like any retryable `upstream_error`."""

    def __init__(self, status: int) -> None:
        super().__init__("upstream_error", "Kobo is unavailable", retryable=True, upstream_status=status)


REFRESH_FINISH_S = 15.0
"""How long a cancelled request keeps waiting for its in-flight refresh to finish (the refresh POST's own timeout is
the HTTP client's), so the rotated tokens still reach the stream."""


async def _finish_despite_cancel[T](task: "asyncio.Task[T]") -> T:
    """Await `task`. If the caller is cancelled meanwhile (say a sibling unit's failure cancels the batch), keep
    waiting up to `REFRESH_FINISH_S` for the task to finish and only then re-raise the cancellation: `asyncio.wait`
    never cancels the task it waits on."""
    loop = asyncio.get_running_loop()
    deadline: float | None = None
    while not task.done():
        timeout = None if deadline is None else deadline - loop.time()
        if timeout is not None and timeout <= 0:
            task.cancel()
            break
        try:
            await asyncio.wait({task}, timeout=timeout)
        except asyncio.CancelledError:
            if deadline is None:
                deadline = loop.time() + REFRESH_FINISH_S
    if deadline is not None:
        task.add_done_callback(lambda t: t.cancelled() or t.exception())  # an outcome nobody reads is not an error
        raise asyncio.CancelledError
    return task.result()


class KoboSession:
    """The op's Kobo tokens, shared by every request of the op (including concurrent ones).

    On a 401 the access token is refreshed and the request retried once. The refresh runs under a lock and only if
    `generation` is still what it was when the failed request was sent: concurrent 401s cause one refresh, and the
    others just retry with the new token. A 401 or 403 that arrives while a refresh is in flight (or after one that
    started since the request was sent) waits for it and retries once with the new token.

    Kobo rotates the refresh token, so once Kobo has answered the refresh, the new tokens must reach the client: the
    refresh, `on_refresh` (which queues the `tokens` line) and the token swap run as one task that a cancelled caller
    still waits for (`_finish_despite_cancel`). `on_refresh` runs before `tokens` and `generation` change, so the
    `tokens` line is queued before any request uses the new token. An op attempts at most one refresh: a 401 after it
    is `auth_expired`. No refresh starts once `should_yield()` (the op's budget is nearly spent): that raises
    `stream.OutOfBudget`, so the unit or page is left for the continuation call, which refreshes with time to spare."""

    def __init__(
        self,
        http: HttpClient,
        tokens: KoboTokens,
        on_refresh: Callable[[KoboTokens], Awaitable[None]],
        should_yield: Callable[[], bool] = lambda: False,
    ) -> None:
        self.http = http
        self.tokens = tokens
        self.generation = 0
        self._on_refresh = on_refresh
        self._should_yield = should_yield
        self._refresh_attempted = False
        self._lock = asyncio.Lock()
        self.removed: list[dict[str, str]] = []
        """Books the library sync reported as removed (see `_library_items`), in the order seen."""

    async def _request(self, url: str, params: Mapping[str, Any], extra_headers: Mapping[str, str]) -> httpx.Response:
        headers = {
            **_HEADERS,
            "Accept": "application/json",
            "Authorization": f"Bearer {self.tokens.access_token}",
            **extra_headers,
        }
        try:
            return await self.http.request("GET", url, params=dict(params), headers=headers)
        except httpx.HTTPError as exc:
            raise KoboUnavailable() from exc

    async def _refresh(self) -> None:
        fresh = await refresh_access_token(self.http, self.tokens)
        await self._on_refresh(fresh)
        self.tokens = fresh
        self.generation += 1

    async def _refresh_after_401(self, generation: int) -> None:
        async with self._lock:
            if self.generation != generation:  # another request already refreshed: just retry
                return
            if self._refresh_attempted:
                raise OpError("auth_expired", _EXPIRED, upstream_status=401)
            if self._should_yield():  # too late to be sure the rotated tokens get out: leave it to the continuation
                raise OutOfBudget
            self._refresh_attempted = True  # before the POST: a failed refresh is never attempted again
            await _finish_despite_cancel(asyncio.create_task(self._refresh()))

    async def _wait_for_refresh(self, generation: int) -> bool:
        """Wait out any refresh in flight; True when the tokens changed since `generation` (worth one retry)."""
        async with self._lock:
            return self.generation != generation

    async def _get(
        self, url: str, params: Mapping[str, Any], extra_headers: Mapping[str, str] | None = None
    ) -> httpx.Response:
        generation = self.generation
        resp = await self._request(url, params, extra_headers or {})
        if resp.status_code == 401:
            await self._refresh_after_401(generation)
            resp = await self._request(url, params, extra_headers or {})
        elif resp.status_code in _AUTH_REJECTED and await self._wait_for_refresh(generation):
            resp = await self._request(url, params, extra_headers or {})
        if resp.status_code in _AUTH_REJECTED:
            raise OpError("auth_expired", _EXPIRED, upstream_status=resp.status_code)
        return resp

    async def get_json(self, path: str, params: Mapping[str, Any]) -> httpx.Response:
        """GET `STORE_API + path` with the Kobo UA, `Accept: application/json` and the bearer token, refreshing once
        on a 401 (see the class). A final 401 or 403 is `auth_expired`; a request that got no answer is
        `KoboUnavailable`. Any other response is returned for the caller to judge."""
        return await self._get(f"{STORE_API}{path}", params)

    async def library_page(self, sync_token: str) -> LibraryPage[str]:
        """One `/v1/library/sync` page. `sync_token` is "" for the first page; the next one comes from the
        `x-kobo-synctoken` response header, and there is more while `x-kobo-sync` is `continue`. Unlike the source,
        a failed page is an error, not the silent end of the library: `KoboSyncRejected` for a 4xx other than an
        auth rejection or a 429 (which may mean Kobo no longer accepts `sync_token`), else a retryable
        `upstream_error`."""
        resp = await self._get(SYNC_URL, SYNC_PARAMS, {"x-kobo-synctoken": sync_token})
        status = resp.status_code
        if 400 <= status < 500 and status != 429:
            raise KoboSyncRejected(status)
        if not resp.is_success:
            raise _unavailable(status)
        try:
            entries = resp.json()
        except ValueError as exc:
            raise _unexpected() from exc
        if not isinstance(entries, list):
            raise _unexpected()
        next_token = resp.headers.get("x-kobo-synctoken", "")
        more = resp.headers.get("x-kobo-sync", "").lower() == "continue"
        if more and (not next_token or next_token == sync_token):  # no new token: continuing would loop forever
            raise _unexpected()
        items: list[LibraryItem] = []
        for entry in entries:
            owned, gone = _library_items(entry)
            items += owned
            self.removed += gone
        return LibraryPage(items=items, next=next_token, more=more)


async def wishlist_page(session: KoboSession, page_index: int) -> LibraryPage[int]:
    """kobo.py `get_wishlist`: one `/v1/user/wishlist` page (`PageIndex` from 0, 100 per page). There is more while
    the page has entries and `page_index + 1 < TotalPageCount` (missing: 1). Unlike the source, a failed page is a
    retryable error rather than the silent end of the wishlist."""
    resp = await session.get_json(WISHLIST_PATH, {"PageIndex": page_index, "PageSize": WISHLIST_PAGE_SIZE})
    if not resp.is_success:
        raise _unavailable(resp.status_code)
    try:
        body = resp.json()
    except ValueError as exc:
        raise _unexpected() from exc
    if not isinstance(body, dict):
        raise _unexpected()
    entries = body.get("Items") or []
    total_pages = body.get("TotalPageCount") or 1
    if not isinstance(entries, list) or isinstance(total_pages, bool) or not isinstance(total_pages, int):
        raise _unexpected()
    items = [item for entry in entries for item in _wishlist_items(entry)]
    return LibraryPage(items=items, next=page_index + 1, more=bool(entries) and page_index + 1 < total_pages)


# --- product search (kobo.py `get_book`) -----------------------------------------------------------------------------

KOBO_LOCALE_PATH: dict[Locale, tuple[str, str]] = {
    "us": ("us", "en"),
    "ca": ("ca", "en"),
    "au": ("au", "en"),
    "de": ("de", "de"),
    "fr": ("fr", "fr"),
    "it": ("it", "it"),
    "es": ("es", "es"),
    "in": ("in", "en"),
}
"""Storefront path segments per locale (kobo.py `_KOBO_LOCALE_PATH`). Only browser-verified ones: uk, jp and br are
deliberately missing, so they get no product URL rather than a guessed one that could 404."""

SEARCH_PATH = "/v1/products"
SEARCH_PAGE_SIZE = 20
SEARCH_CONCURRENCY = 10


@dataclass(frozen=True)
class _SearchKind:
    search_type: str  # `typesToInclude`
    metadata_key: str  # the product's key in each result item
    retailer: LibraryRetailer
    store_type: str  # storefront path segment


_SEARCH_KINDS: dict[BookFormat, _SearchKind] = {
    "ebook": _SearchKind("book", "Book", "kobo_ebook", "ebook"),
    "audiobook": _SearchKind("audiobook", "Audiobook", "kobo_audiobook", "audiobook"),
}


def store_url(locale: Locale, store_type: str, slug: object) -> str | None:
    """kobo.py `_kobo_store_url`: the storefront URL from the API's `Slug` (used verbatim), or None for a locale
    without a verified path or a missing slug."""
    path = KOBO_LOCALE_PATH.get(locale)
    if path is None or not isinstance(slug, str) or not slug:
        return None
    country, lang = path
    return f"https://www.kobo.com/{country}/{lang}/{store_type}/{slug}"


def _decimal(value: object) -> Decimal:
    """A non-negative finite amount from an API number. Anything else raises `ValueError`: never treated as 0."""
    if isinstance(value, bool) or not isinstance(value, int | float | str | Decimal):
        raise ValueError("not an amount")  # noqa: TRY004 -- callers treat every bad amount alike
    try:
        amount = Decimal(str(value)) if isinstance(value, float) else Decimal(value)
    except InvalidOperation:
        raise ValueError("not an amount") from None
    if not amount.is_finite() or amount < 0:
        raise ValueError("not a non-negative amount")
    return amount


def member_price(product: Mapping[str, Any], current: Decimal) -> Decimal | None:
    """kobo.py `_kobo_member_price`: 0 when the book is in a Kobo subscription (Kobo Plus), else the Kobo Love price
    (`ActiveLovePrice`, then `LovePrice`; a number or `{Price}`) when it is below `current`. Applied only for members,
    by the site."""
    if product.get("ApplicableSubscriptions"):
        return Decimal(0)
    love = product.get("ActiveLovePrice") or product.get("LovePrice")
    if isinstance(love, dict):
        love = love.get("Price")
    if love is None:
        return None
    try:
        amount = _decimal(love)
    except ValueError:
        return None
    return amount if amount < current else None


def _priced(
    query: BookQuery, kind: _SearchKind, book_format: BookFormat, locale: Locale, product: Mapping[str, Any]
) -> PriceOutcome:
    price = product["Price"]
    raw_current = _decimal(price.get("Price"))
    current = Decimal(0) if product.get("IsFree") else raw_current
    was = product.get("WasPrice")
    list_price = _decimal(was) if was else raw_current  # as the source: WasPrice, else the price before IsFree
    alt = member_price(product, current)
    currency = resolve_currency(price.get("Currency"), None, REGION_CURRENCY[locale])
    image_id = product.get("ImageId")
    return PriceOutcome(
        key=query.key,
        retailer=kind.retailer,
        format=book_format,
        status="priced",
        currency=currency,
        list_price=to_minor(list_price, currency),
        current_price=to_minor(current, currency),
        alt_price=None if alt is None else to_minor(alt, currency),
        product_url=store_url(locale, kind.store_type, product.get("Slug")),
        image_url=cover_url(image_id) if isinstance(image_id, str) and image_id else None,
    )


KOBO_THROTTLED = "Kobo is throttling requests"


async def search_book(
    session: KoboSession,
    locale: Locale,
    book_format: BookFormat,
    query: BookQuery,
    pacer: AdaptivePacer,
    give_up: GiveUp,
) -> PriceOutcome:
    """kobo.py `get_book`: search by the normalized title and price the first result whose title and authors match
    and that has a price. Unlike the source, a translated edition is never taken (its `Language` names neither the
    store's language nor English, or its title carries such a marker); among the rest, editions in the store's
    language come first, then English ones, each in Kobo's order (`editions.edition_rank_with_language`).

    No results is `unknown`/`not_found`; results without a match (or an empty normalized title, which sends no
    request) are `unknown`/`no_match`. A failed or unreadable search is `skip`/`unavailable`, and a matched price that
    can't be read is `skip`/`no_offer`. An auth failure is never an outcome: it raises `auth_expired`. A 429 backs
    off on the shared pacer and retries (`pacing.paced_send`); once the batch gives up, this and every later book is
    `skip`/`throttled` without a request."""
    kind = _SEARCH_KINDS[book_format]

    def outcome(status: Literal["unknown", "skip"], reason: OutcomeReason) -> PriceOutcome:
        return PriceOutcome(key=query.key, retailer=kind.retailer, format=book_format, status=status, reason=reason)

    title = searchable_title(query.title)
    if title is None:
        return outcome("unknown", "no_match")
    params = {"q": title, "typesToInclude": kind.search_type, "pageindex": 0, "pagesize": SEARCH_PAGE_SIZE}
    try:
        resp = await paced_send(pacer, give_up, lambda: session.get_json(SEARCH_PATH, params), KOBO_THROTTLED)
    except KoboUnavailable:
        return outcome("skip", "unavailable")
    if resp is None:
        return outcome("skip", give_up.reason or "throttled")
    if not resp.is_success:
        return outcome("skip", "unavailable")
    try:
        body = resp.json()
    except ValueError:
        return outcome("skip", "unavailable")
    if not isinstance(body, dict):
        return outcome("skip", "unavailable")
    results = body.get("Items") or []
    if not isinstance(results, list):
        return outcome("skip", "unavailable")
    if not results:
        return outcome("unknown", "not_found")
    best: tuple[int, dict[str, Any]] | None = None
    for result in results:
        product = result.get(kind.metadata_key) if isinstance(result, dict) else None
        if not isinstance(product, dict):
            continue
        product_title = product.get("Title")
        if not isinstance(product_title, str) or not product_title:
            continue
        if not matches(query, product_title, author_names(product.get("Contributors"))):
            continue
        rank = edition_rank_with_language(product.get("Language"), product_title, STORE_LANGUAGE[locale])
        if rank is None or (best is not None and rank >= best[0]):
            continue  # a translated edition is never priced: a cheaper translation would show as a false deal
        price = product.get("Price")
        if not isinstance(price, dict) or price.get("Price") is None:
            continue  # as the source: an unpriced match passes to the next result
        best = (rank, product)
        if rank == 0:
            break
    if best is None:
        return outcome("unknown", "no_match")
    try:
        return _priced(query, kind, book_format, locale, best[1])
    # ValueError includes a ValidationError; ArithmeticError covers an absurd amount that can't be quantized.
    # Either way the price is unreadable: never 0, and never the end of the batch.
    except (ValueError, ArithmeticError):
        return outcome("skip", "no_offer")
