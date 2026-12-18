"""Shared pieces of the fixture recorders: the page and endpoint types, saved sign-in loaders and Amazon's signed GET.

Each `recorders/<retailer>.py` exports `SOURCES: dict[str, Source]`, keyed by kind (`library`, `wishlist`, `search`,
`price`). A `Source` is called lazily (it may read a saved sign-in to pick the Amazon domain) and returns the endpoint
described in the meta file, the hosts the recording may reach, and the page source that yields the pages.

Messages of `StopRecording` are printed: they never contain a token, cookie or response value.
"""

import json
from collections.abc import AsyncIterator, Callable
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import httpx

from dogear_proxy.http_client import HttpClient
from dogear_proxy.retailers.amazon.auth import sign_request
from dogear_proxy.retailers.amazon.locales import AMAZON_LOCALES
from dogear_proxy.retailers.amazon.session import AMAZON_DEFAULT_HEADERS
from dogear_proxy.schemas import AmazonTokens

APP_DIR = Path.home() / "Library" / "Application Support" / "TBR Deal Finder"


class StopRecording(Exception):
    """Stop this retailer. The message is printed, so it must never contain a token or response value."""


@dataclass
class Page:
    """One recorded response. `items` are the raw list entries (counted in the meta); `more` says whether the
    retailer has another page. Retailer-specific scrubbing is applied to `body` before the page is yielded."""

    body: Any
    items: list[Any]
    more: bool
    response_headers: dict[str, str] = field(default_factory=dict)


@dataclass
class Endpoint:
    method: str
    url: str
    params: dict[str, Any]
    notes: str


@dataclass(frozen=True)
class RecordOptions:
    """`queries`: public book titles for search and price recordings (never titles from the maintainer's lists)."""

    queries: tuple[str, ...]


PageSource = Callable[[HttpClient, Endpoint, RecordOptions], AsyncIterator[Page]]
Source = Callable[[], tuple[Endpoint, frozenset[str], PageSource]]


def load_signin(name: str) -> dict[str, Any]:
    """The desktop app's saved sign-in `<name>.json` (read only, never written)."""
    path = APP_DIR / f"{name}.json"
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise StopRecording(f"no usable saved sign-in at {path} ({type(exc).__name__})") from None
    if not isinstance(data, dict):
        raise StopRecording(f"unexpected saved sign-in format in {path}")
    return data


def amazon_tokens() -> AmazonTokens:
    raw = load_signin("audible")
    device = raw.get("device_info") or {}
    try:
        return AmazonTokens(
            locale=raw["locale_code"],
            adp_token=raw["adp_token"],
            device_private_key=raw["device_private_key"],
            access_token=raw["access_token"],
            access_token_expires_ms=0,  # forces an in-memory refresh where the access token is used (Kindle)
            refresh_token=raw["refresh_token"],
            website_cookies=raw["website_cookies"],
            store_authentication_cookie=raw.get("store_authentication_cookie"),
            device_serial=str(device.get("device_serial_number", "")),
        )
    except (KeyError, TypeError, ValueError) as exc:  # a ValidationError would echo input values: type only
        raise StopRecording(f"could not read the saved Amazon sign-in ({type(exc).__name__})") from None


def amazon_domain() -> str:
    """The saved Amazon sign-in's domain (`com` when there is none: the recording then stops at its first request)."""
    try:
        locale = load_signin("audible")["locale_code"]
        return AMAZON_LOCALES[locale].domain
    except (KeyError, StopRecording):
        return "com"


async def amazon_get(
    http: HttpClient, tokens: AmazonTokens, url: str, params: dict[str, Any], extra: dict[str, str]
) -> httpx.Response:
    """One RSA-signed GET; the signature covers the exact path and query sent."""
    full = httpx.URL(url, params=params)
    now = datetime.now(UTC).replace(tzinfo=None)
    signed = sign_request("GET", full.raw_path.decode("ascii"), "", tokens.adp_token, tokens.device_private_key, now)
    return await http.request("GET", str(full), headers={**AMAZON_DEFAULT_HEADERS, **signed, **extra})


def check_status(retailer: str, resp: httpx.Response) -> None:
    if resp.status_code != 200:
        raise StopRecording(f"{retailer} returned HTTP {resp.status_code}")


def json_body(retailer: str, resp: httpx.Response) -> Any:
    try:
        return resp.json()
    except ValueError:
        raise StopRecording(f"{retailer} returned a non-JSON body") from None
