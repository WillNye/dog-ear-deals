"""Chirp recordings: the library and wishlist with the saved sign-in, and anonymous searches for public titles."""

import asyncio
from collections.abc import AsyncIterator, Callable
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
from dogear_proxy.matching import searchable_title
from dogear_proxy.retailers.chirp import (
    AUTH_ERROR_CODES,
    CHIRP_HOST,
    CHIRP_URL,
    LIBRARY_PAGE_SIZE,
    SEARCH_QUERY,
    WISHLIST_ONLY_ON_SALE,
    WISHLIST_PAGE_SIZE,
    WISHLIST_QUERY,
    chirp_headers,
)
from dogear_proxy.retailers.chirp import LIBRARY_QUERY as CHIRP_LIBRARY_QUERY

SEARCH_PAUSE_S = 1.0  # between queries: be gentle


def chirp_token() -> str:
    token = (((load_signin("chirp").get("data") or {}).get("signIn") or {}).get("user") or {}).get("token")
    if not token:
        raise StopRecording("the saved Chirp sign-in has no token")
    return str(token)


async def _account_pages(
    http: HttpClient,
    url: str,
    query: str,
    operation: str,
    page_size: int,
    entries_of: Callable[[dict[str, Any]], Any],
) -> AsyncIterator[Page]:
    """Pages of an account query from page 1 until the first empty one."""
    headers = chirp_headers(chirp_token())
    page = 1
    while True:
        resp = await http.request(
            "POST",
            url,
            headers=headers,
            json={"query": query, "variables": {"page": page, "pageSize": page_size}, "operationName": operation},
        )
        check_status("chirp", resp)
        body = json_body("chirp", resp)
        codes = {e.get("code") for e in body.get("errors") or [] if isinstance(e, dict)}
        if codes & AUTH_ERROR_CODES:
            raise StopRecording("Chirp rejected the saved sign-in; sign in again in the desktop app")
        items = list(entries_of(body.get("data") or {}) or [])
        yield Page(body=body, items=items, more=bool(items))
        page += 1


async def library_pages(http: HttpClient, endpoint: Endpoint, options: RecordOptions) -> AsyncIterator[Page]:
    async for page in _account_pages(
        http,
        endpoint.url,
        CHIRP_LIBRARY_QUERY,
        "AndroidCurrentUserAudiobooks",
        LIBRARY_PAGE_SIZE,
        lambda data: data.get("currentUserAudiobooks"),
    ):
        yield page


def library() -> tuple[Endpoint, frozenset[str], PageSource]:
    ep = Endpoint(
        "POST",
        CHIRP_URL,
        {"operationName": "AndroidCurrentUserAudiobooks", "pageSize": LIBRARY_PAGE_SIZE},
        "GraphQL; page starts at 1; stop at the first empty page",
    )
    return ep, frozenset({CHIRP_HOST}), library_pages


async def wishlist_pages(http: HttpClient, endpoint: Endpoint, options: RecordOptions) -> AsyncIterator[Page]:
    async for page in _account_pages(
        http,
        endpoint.url,
        WISHLIST_QUERY,
        "FetchWishlistDealAudiobooks",
        WISHLIST_PAGE_SIZE,
        lambda data: ((data.get("currentUserWishlist") or {}).get("paginatedItems") or {}).get("objects"),
    ):
        yield page


def wishlist() -> tuple[Endpoint, frozenset[str], PageSource]:
    ep = Endpoint(
        "POST",
        CHIRP_URL,
        {"operationName": "FetchWishlistDealAudiobooks", "pageSize": WISHLIST_PAGE_SIZE},
        "GraphQL; page starts at 1; stop at the first empty page; "
        + ("only books currently on sale (no full-wishlist query found)" if WISHLIST_ONLY_ON_SALE else "full wishlist"),
    )
    return ep, frozenset({CHIRP_HOST}), wishlist_pages


async def search_pages(http: HttpClient, endpoint: Endpoint, options: RecordOptions) -> AsyncIterator[Page]:
    """One anonymous `AudiobookSearch` per query (public titles only), searched by normalized title like the op."""
    for number, raw in enumerate(options.queries):
        title = searchable_title(raw)
        if title is None:
            raise StopRecording("a --query normalizes to an empty title")
        if number:
            await asyncio.sleep(SEARCH_PAUSE_S)
        resp = await http.request(
            "POST",
            endpoint.url,
            headers=chirp_headers(None),
            json={
                "query": SEARCH_QUERY,
                "variables": {"query": title, "filter": "all", "page": 1, "promotionFilter": "default"},
                "operationName": "AudiobookSearch",
            },
        )
        check_status("chirp", resp)
        body = json_body("chirp", resp)
        items = list((((body.get("data") or {}).get("audiobooks") or {}).get("objects")) or [])
        yield Page(body=body, items=items, more=number + 1 < len(options.queries))


def search() -> tuple[Endpoint, frozenset[str], PageSource]:
    ep = Endpoint(
        "POST",
        CHIRP_URL,
        {"operationName": "AudiobookSearch", "filter": "all", "page": 1, "promotionFilter": "default"},
        "GraphQL; anonymous; one page per query, searched by normalized title",
    )
    return ep, frozenset({CHIRP_HOST}), search_pages


SOURCES: dict[str, Source] = {"library": library, "wishlist": wishlist, "search": search}
