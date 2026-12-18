"""Audible recordings."""

import math
from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta
from typing import Any

from recorders.common import (
    Endpoint,
    Page,
    PageSource,
    RecordOptions,
    Source,
    amazon_domain,
    amazon_get,
    amazon_tokens,
    check_status,
    json_body,
)

from dogear_proxy.http_client import HttpClient
from dogear_proxy.matching import normalized_title
from dogear_proxy.retailers.amazon.audible import (
    AUDIBLE_PAGE_SIZE,
    AUDIBLE_RESPONSE_GROUPS,
    AUDIBLE_SEARCH_PAGE_SIZE,
    AUDIBLE_SEARCH_RESPONSE_GROUPS,
    AUDIBLE_WISHLIST_PAGE_SIZE,
    AUDIBLE_WISHLIST_RESPONSE_GROUPS,
)

RECORDED_ITEMS = 3
"""Items kept per list (`record_fixtures.MAX_LIST_ITEMS`). Pages report only these, and the list sizes the recordings
keep (the `total-count` header, the wishlist's `total_results`) are set to this count: the account's real library and
wishlist sizes never reach a fixture or meta file."""
SYNTHETIC_EPOCH = datetime(2000, 1, 1, tzinfo=UTC)


def _parsed(value: str) -> datetime | None:
    try:
        moment = datetime.fromisoformat(value)
    except ValueError:
        return None
    return moment if moment.tzinfo is not None else moment.replace(tzinfo=UTC)


def synthetic_times(values: list[str]) -> dict[str, str]:
    """Each distinct timestamp mapped to a synthetic one from 2000-01-01T00:00:00.000Z, one second apart, in the
    same order: the account's real purchase or wishlist times are replaced, their order within the page is kept.
    Unparseable values sort first."""
    distinct = sorted(set(values), key=lambda v: (_parsed(v) is not None, _parsed(v) or SYNTHETIC_EPOCH, v))
    return {
        original: (SYNTHETIC_EPOCH + timedelta(seconds=rank)).strftime("%Y-%m-%dT%H:%M:%S.000Z")
        for rank, original in enumerate(distinct)
    }


def _date_slots(entry: dict[str, Any], keys: tuple[str, ...]) -> list[tuple[dict[str, Any], str]]:
    slots = [(entry, key) for key in keys if isinstance(entry.get(key), str)]
    status = entry.get("library_status")
    if isinstance(status, dict) and isinstance(status.get("date_added"), str):
        slots.append((status, "date_added"))
    return slots


def scrub_times(entries: Any, keys: tuple[str, ...]) -> None:
    """Replace the account's own timestamps (`keys` on each entry, and `library_status.date_added`) in place."""
    slots = [slot for entry in entries or [] if isinstance(entry, dict) for slot in _date_slots(entry, keys)]
    mapping = synthetic_times([holder[key] for holder, key in slots])
    for holder, key in slots:
        holder[key] = mapping[holder[key]]


def scrub_library(body: Any) -> Any:
    """Purchase and added-to-library times are the account's own history: replaced by synthetic ones."""
    if isinstance(body, dict):
        scrub_times(body.get("items"), ("purchase_date", "date_added"))
    return body


def _synthetic_count_headers(resp_headers: Any, kept: int) -> dict[str, str]:
    return {"total-count": str(kept)} if "total-count" in resp_headers else {}


async def library_pages(http: HttpClient, endpoint: Endpoint, options: RecordOptions) -> AsyncIterator[Page]:
    tokens = amazon_tokens()
    page = 1
    while True:
        resp = await amazon_get(http, tokens, endpoint.url, {**endpoint.params, "page": page}, {})
        check_status("audible", resp)
        body = scrub_library(json_body("audible", resp))
        items = list(body.get("items") or [])
        try:  # as the op pages: the total-count header, else a full page means more
            more = page < math.ceil(int(resp.headers["total-count"]) / AUDIBLE_PAGE_SIZE)
        except (KeyError, ValueError):
            more = len(items) == AUDIBLE_PAGE_SIZE
        kept = items[:RECORDED_ITEMS]
        yield Page(body=body, items=kept, more=more, response_headers=_synthetic_count_headers(resp.headers, len(kept)))
        page += 1


def library() -> tuple[Endpoint, frozenset[str], PageSource]:
    domain = amazon_domain()
    ep = Endpoint(
        "GET",
        f"https://api.audible.{domain}/1.0/library",
        {"num_results": AUDIBLE_PAGE_SIZE, "response_groups": AUDIBLE_RESPONSE_GROUPS},
        "RSA-signed (x-adp-*); page starts at 1; more while page < ceil(total-count / num_results), else a full page "
        "means more. Purchase and library-added times are synthetic; recorded counts are the kept items, not the "
        "library size",
    )
    return ep, frozenset({f"api.audible.{domain}"}), library_pages


def scrub_wishlist(body: Any) -> Any:
    """When each book was added to the wishlist is the account's own history: replaced by synthetic times."""
    if isinstance(body, dict):
        scrub_times(body.get("products"), ("added_timestamp",))
    return body


async def wishlist_pages(http: HttpClient, endpoint: Endpoint, options: RecordOptions) -> AsyncIterator[Page]:
    tokens = amazon_tokens()
    page = 0
    while True:
        resp = await amazon_get(http, tokens, endpoint.url, {**endpoint.params, "page": page}, {})
        check_status("audible", resp)
        body = scrub_wishlist(json_body("audible", resp))
        items = list(body.get("products") or [])
        total = resp.headers.get("total-count", body.get("total_results"))
        if total is not None:
            more = page + 1 < math.ceil(int(total) / AUDIBLE_WISHLIST_PAGE_SIZE)
        else:
            more = len(items) == AUDIBLE_WISHLIST_PAGE_SIZE
        kept = items[:RECORDED_ITEMS]
        if "total_results" in body:
            body["total_results"] = len(kept)
        yield Page(body=body, items=kept, more=more, response_headers=_synthetic_count_headers(resp.headers, len(kept)))
        page += 1


def wishlist() -> tuple[Endpoint, frozenset[str], PageSource]:
    domain = amazon_domain()
    ep = Endpoint(
        "GET",
        f"https://api.audible.{domain}/1.0/wishlist",
        {"num_results": AUDIBLE_WISHLIST_PAGE_SIZE, "response_groups": AUDIBLE_WISHLIST_RESPONSE_GROUPS},
        "RSA-signed (x-adp-*); page starts at 0; more while page + 1 < ceil(total / num_results), total from the "
        "total-count header, else the body's total_results, else a full page means more. Added times are synthetic; "
        "total_results and recorded counts are the kept items, not the wishlist size",
    )
    return ep, frozenset({f"api.audible.{domain}"}), wishlist_pages


async def search_pages(http: HttpClient, endpoint: Endpoint, options: RecordOptions) -> AsyncIterator[Page]:
    """One catalog search per query (public titles only), with an empty author, as `audible.search` sends it."""
    tokens = amazon_tokens()
    for number, query in enumerate(options.queries, start=1):
        params = {
            "num_results": endpoint.params["num_results"],
            "author": "",
            "title": normalized_title(query),
            "response_groups": endpoint.params["response_groups"],
        }
        resp = await amazon_get(http, tokens, endpoint.url, params, {})
        check_status("audible", resp)
        body = json_body("audible", resp)
        items = list(body.get("products") or [])
        yield Page(body=body, items=items, more=number < len(options.queries))


def search() -> tuple[Endpoint, frozenset[str], PageSource]:
    domain = amazon_domain()
    ep = Endpoint(
        "GET",
        f"https://api.audible.{domain}/1.0/catalog/products",
        {"num_results": AUDIBLE_SEARCH_PAGE_SIZE, "author": "", "response_groups": AUDIBLE_SEARCH_RESPONSE_GROUPS},
        "RSA-signed (x-adp-*); one request per query: title = the query's normalized title, author empty; "
        "search_page_<n> answers queries[n-1]",
    )
    return ep, frozenset({f"api.audible.{domain}"}), search_pages


SOURCES: dict[str, Source] = {"library": library, "wishlist": wishlist, "search": search}
