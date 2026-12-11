"""Libro.fm sign-in and library, ported from the source app's `librofm.py`. Upstream bodies are never surfaced."""

from typing import Any

import httpx
from pydantic import SecretStr

from dogear_proxy.http_client import HttpClient
from dogear_proxy.retailers import LibraryPage, digits_only
from dogear_proxy.schemas import LibraryItem, LibroTokens
from dogear_proxy.stream import OpError

LIBRO_HOST = "libro.fm"
TOKEN_URL = f"https://{LIBRO_HOST}/oauth/token"
LIBRARY_URL = f"https://{LIBRO_HOST}/api/v11/library"
LIBRO_HEADERS = {
    "User-Agent": "okhttp/3.14.9",
    "X-LibroFm-Device": "sdk_phone_x86_64",
    "X-LibroFm-OsVer": "Android 11",
    "X-LibroFm-AppVer": "7.6.1",
}
_AUTH_REJECTED = frozenset({400, 401})


async def sign_in(http: HttpClient, username: str, password: SecretStr) -> LibroTokens:
    try:
        resp = await http.request(
            "POST",
            TOKEN_URL,
            headers=LIBRO_HEADERS,
            json={"grant_type": "password", "username": username, "password": password.get_secret_value()},
        )
    except httpx.HTTPError as exc:
        raise OpError("upstream_error", "Libro.fm is unavailable", retryable=True) from exc
    status = resp.status_code
    if status in _AUTH_REJECTED:
        raise OpError("auth_expired", "Libro.fm sign-in failed", upstream_status=status)
    if status != 200:
        raise OpError("upstream_error", "Libro.fm is unavailable", retryable=True, upstream_status=status)
    try:
        return LibroTokens(access_token=str(resp.json()["access_token"]))
    except (ValueError, KeyError, TypeError) as exc:
        raise OpError("upstream_error", "Libro.fm returned an unexpected response", retryable=False) from exc


def _unexpected() -> OpError:
    return OpError("upstream_error", "Libro.fm returned an unexpected response", retryable=False)


def https_url(cover_url: str) -> str:
    """Libro.fm cover URLs are protocol-relative (`//covers.libro.fm/...`); prefix https (librofm.py:15)."""
    return f"https:{cover_url}" if cover_url.startswith("//") else cover_url


def _library_item(raw: Any) -> LibraryItem | None:
    if not isinstance(raw, dict) or not isinstance(raw.get("title"), str):
        return None
    authors = [a for a in raw.get("authors") or [] if isinstance(a, str)]
    cover = raw.get("cover_url")
    return LibraryItem(
        retailer="librofm",
        format="audiobook",
        title=raw["title"],
        authors=", ".join(authors),
        ebook_asin=None,
        audiobook_isbn=digits_only(raw.get("isbn")),
        image_url=https_url(cover) if isinstance(cover, str) and cover else None,
    )


async def library_page(http: HttpClient, tokens: LibroTokens, page: int) -> LibraryPage[int]:
    """`GET /api/v11/library?page=<n>` from page 1 until `total_pages`. A 401 is `auth_expired` (the source app
    deletes its saved sign-in then); any other failure is an error, never a short library."""
    try:
        resp = await http.request(
            "GET",
            LIBRARY_URL,
            headers={**LIBRO_HEADERS, "authorization": f"Bearer {tokens.access_token}"},
            params={"page": page},
        )
    except httpx.HTTPError as exc:
        raise OpError("upstream_error", "Libro.fm is unavailable", retryable=True) from exc
    status = resp.status_code
    if status in (401, 403):
        raise OpError("auth_expired", "Libro.fm session expired", upstream_status=status)
    if status != 200:
        raise OpError("upstream_error", "Libro.fm is unavailable", retryable=True, upstream_status=status)
    try:
        body = resp.json()
        total_pages = int(body["total_pages"])
        raw_items = body.get("audiobooks") or []
    except (ValueError, KeyError, TypeError, AttributeError) as exc:
        raise _unexpected() from exc
    if not isinstance(raw_items, list):
        raise _unexpected()
    items = [item for raw in raw_items if (item := _library_item(raw)) is not None]
    return LibraryPage(items=items, next=page + 1, more=page < total_pages)
