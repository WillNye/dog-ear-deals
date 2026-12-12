"""Libro.fm recordings."""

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
from dogear_proxy.matching import normalized_title
from dogear_proxy.retailers import digits_only
from dogear_proxy.retailers.librofm import (
    DETAILS_URL,
    LIBRO_HEADERS,
    LIBRO_HOST,
    SEARCH_PARAMS,
    SEARCH_URL,
    WISHLIST_URL,
)


def libro_headers() -> dict[str, str]:
    token = load_signin("librofm").get("access_token")
    if not token:
        raise StopRecording("the saved Libro.fm sign-in has no token")
    return {**LIBRO_HEADERS, "authorization": f"Bearer {token}"}


async def library_pages(http: HttpClient, endpoint: Endpoint, options: RecordOptions) -> AsyncIterator[Page]:
    headers = libro_headers()
    page = 1
    while True:
        resp = await http.request("GET", endpoint.url, headers=headers, params={"page": page})
        if resp.status_code == 401:  # unlike the source app, never delete librofm.json
            raise StopRecording("Libro.fm rejected the saved sign-in (401); sign in again in the desktop app")
        check_status("librofm", resp)
        body = json_body("librofm", resp)
        yield Page(body=body, items=list(body.get("audiobooks") or []), more=page + 1 <= int(body["total_pages"]))
        page += 1


def library() -> tuple[Endpoint, frozenset[str], PageSource]:
    ep = Endpoint("GET", f"https://{LIBRO_HOST}/api/v11/library", {}, "page starts at 1; stop after total_pages")
    return ep, frozenset({LIBRO_HOST}), library_pages


_COLLECTION_DROP = ("sort_filter_content", "share_url", "name")
"""Collection keys no op reads: UI sort and filter enums and the collection's display name (generic labels that
also occur as JSON keys, so their sanitized originals trip the leak check), and the list's share link."""


def scrub_collection(body: Any) -> Any:
    """Drop `user_info` (account state) and the collection keys no op reads, before sanitizing."""
    if not isinstance(body, dict):
        return body
    body = {k: v for k, v in body.items() if k != "user_info"}
    collection = body.get("audiobook_collection")
    if isinstance(collection, dict):
        body["audiobook_collection"] = {k: v for k, v in collection.items() if k not in _COLLECTION_DROP}
    return body


def collection_audiobooks(body: Any) -> list[Any]:
    collection = body.get("audiobook_collection") if isinstance(body, dict) else None
    return list((collection.get("audiobooks") if isinstance(collection, dict) else None) or [])


def _stop_if_rejected(status: int) -> None:
    if status in (401, 403):  # unlike the source app, never delete librofm.json
        raise StopRecording(f"Libro.fm rejected the saved sign-in ({status}); sign in again in the desktop app")


async def wishlist_pages(http: HttpClient, endpoint: Endpoint, options: RecordOptions) -> AsyncIterator[Page]:
    headers = libro_headers()
    page = 1
    while True:
        resp = await http.request("GET", endpoint.url, headers=headers, params={"page": page})
        _stop_if_rejected(resp.status_code)
        check_status("librofm", resp)
        body = scrub_collection(json_body("librofm", resp))
        collection = body.get("audiobook_collection") or {}
        more = bool(collection) and page < int(collection.get("total_pages") or 0)
        yield Page(body=body, items=collection_audiobooks(body), more=more)
        page += 1


def wishlist() -> tuple[Endpoint, frozenset[str], PageSource]:
    ep = Endpoint(
        "GET",
        WISHLIST_URL,
        {},
        "page starts at 1; audiobook_collection.audiobooks; stop after audiobook_collection.total_pages (the source's "
        "data.wishlist is not in the v11 response); user_info, sort_filter_content, share_url and name dropped",
    )
    return ep, frozenset({LIBRO_HOST}), wishlist_pages


async def search_body(http: HttpClient, headers: dict[str, str], query: str) -> Any:
    params = {"q": normalized_title(query), **SEARCH_PARAMS}
    resp = await http.request("GET", SEARCH_URL, headers=headers, params=params)
    _stop_if_rejected(resp.status_code)
    check_status("librofm", resp)
    return scrub_collection(json_body("librofm", resp))


async def search_pages(http: HttpClient, endpoint: Endpoint, options: RecordOptions) -> AsyncIterator[Page]:
    """One page per query (public titles only)."""
    headers = libro_headers()
    for n, query in enumerate(options.queries, start=1):
        body = await search_body(http, headers, query)
        yield Page(body=body, items=collection_audiobooks(body), more=n < len(options.queries))


def search() -> tuple[Endpoint, frozenset[str], PageSource]:
    ep = Endpoint(
        "GET",
        SEARCH_URL,
        {"q": "<normalized title>", **SEARCH_PARAMS},
        "one page per query; only the first result page; audiobook_collection.audiobooks; user_info, "
        "sort_filter_content, share_url and name dropped",
    )
    return ep, frozenset({LIBRO_HOST}), search_pages


_DATA_DROP = ("related_audiobooks", "playlists", "gift_info")
_PURCHASE_DROP = ("owned", "wishlist_status", "pending_preorder", "action_properties", "credit_restricted")
"""Details keys no op reads that describe the signed-in account (ownership, wishlist, credits, membership copy) or
other books."""


def scrub_details(body: Any) -> Any:
    """Drop `user_info`, the account-specific `purchase_info` keys and the lists of other books, before sanitizing."""
    if not isinstance(body, dict):
        return body
    body = {k: v for k, v in body.items() if k != "user_info"}
    data = body.get("data")
    if isinstance(data, dict):
        data = {k: v for k, v in data.items() if k not in _DATA_DROP}
        purchase = data.get("purchase_info")
        if isinstance(purchase, dict):
            data["purchase_info"] = {k: v for k, v in purchase.items() if k not in _PURCHASE_DROP}
        body["data"] = data
    return body


def _first_isbn(query: str, results: list[Any]) -> str:
    """The first result with the query's normalized title (the first result at all when none has it)."""
    wanted = normalized_title(query)
    usable = [r for r in results if isinstance(r, dict) and digits_only(r.get("isbn")) is not None]
    for raw in usable:
        if isinstance(raw.get("title"), str) and normalized_title(raw["title"]) == wanted:
            return str(digits_only(raw["isbn"]))
    if not usable:
        raise StopRecording("a price query found no result with an ISBN")
    return str(digits_only(usable[0]["isbn"]))


async def price_pages(http: HttpClient, endpoint: Endpoint, options: RecordOptions) -> AsyncIterator[Page]:
    """Per query (public titles only): a search kept in memory, then the first match's details, recorded."""
    headers = libro_headers()
    for n, query in enumerate(options.queries, start=1):
        isbn = _first_isbn(query, collection_audiobooks(await search_body(http, headers, query)))
        resp = await http.request("GET", f"{DETAILS_URL}/{isbn}", headers=headers)
        _stop_if_rejected(resp.status_code)
        check_status("librofm", resp)
        body = scrub_details(json_body("librofm", resp))
        yield Page(body=body, items=[body.get("data")] if isinstance(body, dict) else [], more=n < len(options.queries))


def price() -> tuple[Endpoint, frozenset[str], PageSource]:
    ep = Endpoint(
        "GET",
        f"{DETAILS_URL}/<isbn>",
        {},
        "one page per query: a title search (not recorded), then the details of the first result with the query's "
        "normalized title; data.purchase_info.price (no currency field), data.audiobook.cover_url; user_info, "
        "data.{related_audiobooks,playlists,gift_info} and account-specific purchase_info keys dropped",
    )
    return ep, frozenset({LIBRO_HOST}), price_pages


SOURCES: dict[str, Source] = {"library": library, "wishlist": wishlist, "search": search, "price": price}
