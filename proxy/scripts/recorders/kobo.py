"""Kobo recordings. Kobo tokens are never refreshed here: that would rotate the desktop app's refresh token."""

import re
from collections.abc import AsyncIterator
from typing import Any

from recorders.common import (
    Endpoint,
    Page,
    PageSource,
    RecordOptions,
    Source,
    StopRecording,
    check_status,
    json_body,
    load_signin,
)

from dogear_proxy.http_client import HttpClient
from dogear_proxy.retailers import kobo

KOBO_REJECTED = (
    "Kobo rejected the saved access token (401). Not refreshing: that would rotate the desktop app's refresh token. "
    "Open the desktop app so it refreshes its Kobo sign-in, then rerun."
)


def kobo_access_token() -> str:
    token = load_signin("kobo").get("AccessToken")
    if not token:
        raise StopRecording("the saved Kobo sign-in has no access token")
    return str(token)


async def library_pages(http: HttpClient, endpoint: Endpoint, options: RecordOptions) -> AsyncIterator[Page]:
    token = kobo_access_token()
    sync_token = ""
    while True:
        resp = await http.request(
            "GET",
            endpoint.url,
            params=endpoint.params,
            headers={
                "User-Agent": kobo.USER_AGENT,
                "Accept": "application/json",
                "Authorization": f"Bearer {token}",
                "x-kobo-synctoken": sync_token,
            },
        )
        if resp.status_code == 401:
            raise StopRecording(KOBO_REJECTED)
        check_status("kobo", resp)
        body = json_body("kobo", resp)
        sync = resp.headers.get("x-kobo-sync", "")
        sync_token = resp.headers.get("x-kobo-synctoken", "")
        more = sync.lower() == "continue"
        headers = {"x-kobo-sync": sync, "x-kobo-synctoken": sync_token}
        yield Page(body=body, items=list(body) if isinstance(body, list) else [], more=more, response_headers=headers)


def library() -> tuple[Endpoint, frozenset[str], PageSource]:
    ep = Endpoint(
        "GET",
        kobo.SYNC_URL,
        kobo.SYNC_PARAMS,
        "request header x-kobo-synctoken (empty first); next token from the response header; continue while "
        "response header x-kobo-sync is 'continue' (headers per page are in pages[].response_headers)",
    )
    return ep, frozenset({kobo.STORE_HOST}), library_pages


SEARCH_URL = f"{kobo.STORE_API}/v1/products"
SEARCH_TYPES = ("book", "audiobook")


async def _kobo_get(http: HttpClient, url: str, params: dict[str, Any], extra: dict[str, str] | None = None) -> Any:
    """One GET with the saved access token. A 401 stops the recording: the token is never refreshed here."""
    resp = await http.request(
        "GET",
        url,
        params=params,
        headers={
            "User-Agent": kobo.USER_AGENT,
            "Accept": "application/json",
            "Authorization": f"Bearer {kobo_access_token()}",
            **(extra or {}),
        },
    )
    if resp.status_code == 401:
        raise StopRecording(KOBO_REJECTED)
    check_status("kobo", resp)
    return json_body("kobo", resp)


async def search_pages(http: HttpClient, endpoint: Endpoint, options: RecordOptions) -> AsyncIterator[Page]:
    """Per query, one `book` search then one `audiobook` search: the pages alternate."""
    requests = [(query, search_type) for query in options.queries for search_type in SEARCH_TYPES]
    for number, (query, search_type) in enumerate(requests, start=1):
        params = {**endpoint.params, "q": query, "typesToInclude": search_type}
        body = await _kobo_get(http, endpoint.url, params)
        items = body.get("Items") if isinstance(body, dict) else None
        yield Page(body=body, items=items if isinstance(items, list) else [], more=number < len(requests))


def search() -> tuple[Endpoint, frozenset[str], PageSource]:
    ep = Endpoint(
        "GET",
        SEARCH_URL,
        {"pageindex": 0, "pagesize": 20},
        "q = each --query in order; per query one typesToInclude=book page then one typesToInclude=audiobook page, "
        "so odd pages are book (metadata key Book) and even pages audiobook (metadata key Audiobook)",
    )
    return ep, frozenset({kobo.STORE_HOST}), search_pages


WISHLIST_URL = f"{kobo.STORE_API}{kobo.WISHLIST_PATH}"
_PRICE_KEY = re.compile(r"price|savings", re.IGNORECASE)
_ISO_TIME = re.compile(r"^(\d{4}-\d{2}-\d{2})(T\d{2}:\d{2}:\d{2})?(\.\d+)?(Z|[+-]\d{2}:?\d{2})?$")
SYNTHETIC_PRICE = 9.99
SYNTHETIC_POINTS = 1000


def _synthetic_time(value: str) -> str:
    """The same timestamp shape with every digit fixed: 2000-01-01, 00:00:00, zero fractions."""
    found = _ISO_TIME.match(value)
    if found is None:
        return value
    _date, clock, fraction, zone = found.groups()
    return (
        "2000-01-01"
        + ("T00:00:00" if clock else "")
        + ("." + "0" * (len(fraction) - 1) if fraction else "")
        + (zone or "")
    )


def scrub_quasi_identifiers(obj: Any, *, in_price: bool = False) -> Any:
    """Kobo-specific scrubbing of a personal list (the wishlist), before the generic sanitizer. Titles and ids are
    the sanitizer's job; these fields are not personal one by one, but together they could tell which books are on
    the list: rating histograms (become all 1s), every timestamp (`DateAdded`, `LifeCycleDates`, ...: every digit
    fixed) and exact prices (a positive amount under a price key becomes 9.99, or 1000 for whole numbers such as
    points; 0 and the -1 "not for sale" sentinel stay)."""
    if isinstance(obj, dict):
        out: dict[str, Any] = {}
        for key, value in obj.items():
            if key == "RatingHistogram" and isinstance(value, dict):
                out[key] = dict.fromkeys(value, 1)
            else:
                out[key] = scrub_quasi_identifiers(value, in_price=in_price or bool(_PRICE_KEY.search(str(key))))
        return out
    if isinstance(obj, list):
        return [scrub_quasi_identifiers(value, in_price=in_price) for value in obj]
    if isinstance(obj, str):
        return _synthetic_time(obj)
    if in_price and isinstance(obj, int | float) and not isinstance(obj, bool) and obj > 0:
        return SYNTHETIC_POINTS if isinstance(obj, int) else SYNTHETIC_PRICE
    return obj


async def wishlist_pages(http: HttpClient, endpoint: Endpoint, options: RecordOptions) -> AsyncIterator[Page]:
    page_index = 0
    while True:
        body = scrub_quasi_identifiers(
            await _kobo_get(http, endpoint.url, {**endpoint.params, "PageIndex": page_index})
        )
        items = body.get("Items") if isinstance(body, dict) else None
        items = items if isinstance(items, list) else []
        total_pages = (body.get("TotalPageCount") if isinstance(body, dict) else None) or 1
        page_index += 1
        more = bool(items) and isinstance(total_pages, int) and page_index < total_pages
        yield Page(body=body, items=items, more=more)
        if not more:
            return


def wishlist() -> tuple[Endpoint, frozenset[str], PageSource]:
    ep = Endpoint(
        "GET",
        WISHLIST_URL,
        {"PageSize": kobo.WISHLIST_PAGE_SIZE},
        "PageIndex from 0; more while Items is non-empty and PageIndex + 1 < TotalPageCount (missing → 1); each "
        "Items[].ProductMetadata holds a Book and/or an Audiobook",
    )
    return ep, frozenset({kobo.STORE_HOST}), wishlist_pages


SOURCES: dict[str, Source] = {"library": library, "search": search, "wishlist": wishlist}
