"""Kobo device pairing, token refresh and library sync, ported from the source app's `kobo.py`. Upstream bodies are never
surfaced. The proxy is stateless: the device identity comes in as args and goes back out in the result."""

import base64
import html
import re
import secrets
import string
import urllib.parse
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Any

import httpx

from dogear_proxy.http_client import HttpClient
from dogear_proxy.retailers import LibraryPage
from dogear_proxy.schemas import BookFormat, KoboTokens, LibraryItem, LibraryRetailer
from dogear_proxy.stream import OpError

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


def is_allowed_poll_url(url: str) -> bool:
    """True only for an https URL on a Kobo host (default port, no credentials)."""
    try:
        parsed = urllib.parse.urlparse(url)
        port = parsed.port
    except ValueError:
        return False
    return (
        parsed.scheme == "https"
        and parsed.hostname in KOBO_HOSTS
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
    if not (poll_match and start_match and code_match):
        raise OpError("upstream_error", "Kobo changed its activation page", retryable=False)
    return Activation(
        poll_url=f"{AUTH_BASE}{html.unescape(poll_match.group(1))}",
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


def _library_items(entry: Any) -> list[LibraryItem]:
    """Items from one sync entry. Like the source, only `NewEntitlement`/`ChangedEntitlement` entries count (sync
    also sends e.g. `ChangedProductMetadata`, `ChangedReadingState`), and a product needs a `Title`."""
    if not isinstance(entry, dict):
        return []
    entitlement = entry.get("NewEntitlement") or entry.get("ChangedEntitlement")
    if not isinstance(entitlement, dict):
        return []
    items = []
    for key, retailer, book_format in _ENTITLEMENT_KINDS:
        product = entitlement.get(key)
        if not isinstance(product, dict) or not isinstance(product.get("Title"), str) or not product["Title"]:
            continue
        image_id = product.get("ImageId")
        items.append(
            LibraryItem(
                retailer=retailer,
                format=book_format,
                title=product["Title"],
                authors=", ".join(author_names(product.get("Contributors") or product.get("ContributorRoles"))),
                ebook_asin=None,
                audiobook_isbn=None,
                image_url=cover_url(image_id) if isinstance(image_id, str) and image_id else None,
            )
        )
    return items


class KoboSession:
    """The op's Kobo tokens. On a 401 the access token is refreshed once and the request retried; the refreshed
    tokens (with the rotated refresh token) go to `on_refresh` before any further request. A second 401 is
    `auth_expired`."""

    def __init__(
        self, http: HttpClient, tokens: KoboTokens, on_refresh: Callable[[KoboTokens], Awaitable[None]]
    ) -> None:
        self.http = http
        self.tokens = tokens
        self._on_refresh = on_refresh
        self._refreshed = False

    async def _sync_request(self, sync_token: str) -> httpx.Response:
        return await _send(
            self.http,
            "GET",
            SYNC_URL,
            params=SYNC_PARAMS,
            headers={
                **_HEADERS,
                "Accept": "application/json",
                "Authorization": f"Bearer {self.tokens.access_token}",
                "x-kobo-synctoken": sync_token,
            },
        )

    async def library_page(self, sync_token: str) -> LibraryPage[str]:
        """One `/v1/library/sync` page. `sync_token` is "" for the first page; the next one comes from the
        `x-kobo-synctoken` response header, and there is more while `x-kobo-sync` is `continue`. Unlike the source,
        a failed page is an error, not the silent end of the library."""
        resp = await self._sync_request(sync_token)
        if resp.status_code == 401:
            if self._refreshed:
                raise OpError("auth_expired", _EXPIRED, upstream_status=401)
            self._refreshed = True
            self.tokens = await refresh_access_token(self.http, self.tokens)
            await self._on_refresh(self.tokens)
            resp = await self._sync_request(sync_token)
        status = resp.status_code
        if status in _AUTH_REJECTED:
            raise OpError("auth_expired", _EXPIRED, upstream_status=status)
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
        items = [item for entry in entries for item in _library_items(entry)]
        return LibraryPage(items=items, next=next_token, more=more)
