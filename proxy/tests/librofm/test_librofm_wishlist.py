"""`librofm.wishlist`: the live v11 response is `audiobook_collection.{audiobooks, page, total_pages}` (the source
app's `data.wishlist` is not in it)."""

import copy
import logging
from typing import Any

import httpx
import pytest
import respx
from op_helpers import LIBRO_TOKENS, assert_valid, checkpoints, decode_b64_json, fixture, items, run_lines, types

from dogear_proxy.contracts import WishlistItem
from dogear_proxy.ops.registry import lookup

URL = "https://libro.fm/api/v11/explore/wishlist"
OP = "librofm.wishlist"


def logged(caplog: pytest.LogCaptureFixture) -> str:
    """Every log record that would reach production logs: `logs.configure_logging` sets httpx and httpcore to
    WARNING, so only their records below WARNING (the request lines, with URLs) are left out."""
    return "\n".join(
        r.getMessage()
        for r in caplog.records
        if r.levelno >= logging.WARNING or not r.name.startswith(("httpx", "httpcore"))
    )


async def run(cursor: str | None = None) -> list[dict[str, Any]]:
    return await run_lines(OP, "librofm", LIBRO_TOKENS, args={}, cursor=cursor)


def page_body(page: int, total_pages: int) -> dict[str, Any]:
    """The recorded page renumbered, with its ISBNs made unique per page."""
    body = copy.deepcopy(fixture("librofm", "wishlist_page_1"))
    collection = body["audiobook_collection"]
    collection["page"], collection["total_pages"] = page, total_pages
    for book in collection["audiobooks"]:
        book["isbn"] = book["isbn"] + 100 * (page - 1)
        book["title"] = f"{book['title']} p{page}"
    return body


def by_page(request: httpx.Request, bodies: dict[str, dict[str, Any]]) -> httpx.Response:
    return httpx.Response(200, json=bodies[request.url.params["page"]])


@respx.mock
async def test_librofm_wishlist_streams_items() -> None:
    route = respx.get(URL).respond(200, json=fixture("librofm", "wishlist_page_1"))
    lines = await run()
    assert types(lines) == ["item", "item", "item", "progress", "done"]
    assert items(lines)[0] == {
        "retailer": "librofm",
        "format": "audiobook",
        "title": "Sample Title 1",
        "authors": "Sample Authors 1",
        "ebookAsin": None,
        "audiobookIsbn": "9780000000001",
        "imageUrl": "https://example.invalid/cover.jpg",
    }
    assert_valid(lines, WishlistItem)
    assert lines[-1] == {"type": "done"}
    request = route.calls.last.request
    assert request.method == "GET"
    assert request.url.params["page"] == "1"
    assert request.headers["authorization"] == "Bearer FAKE-LIBRO-TOKEN"
    assert request.headers["user-agent"] == "okhttp/3.14.9"
    assert request.headers["x-librofm-appver"] == "7.6.1"


@respx.mock
async def test_librofm_wishlist_joins_authors_and_tolerates_missing_cover() -> None:
    body = fixture("librofm", "wishlist_page_1")
    book = body["audiobook_collection"]["audiobooks"][0]
    book["authors"] = ["A One", "B Two"]
    del book["cover_url"]
    respx.get(URL).respond(200, json=body)
    first = items(await run())[0]
    assert (first["authors"], first["imageUrl"]) == ("A One, B Two", None)


@respx.mock
async def test_librofm_wishlist_resumes_from_cursor() -> None:
    bodies = {str(n): page_body(n, 3) for n in (1, 2, 3)}
    route = respx.get(URL).mock(side_effect=lambda request: by_page(request, bodies))
    lines = await run()
    assert len(items(lines)) == 9
    assert [decode_b64_json(c) for c in checkpoints(lines)] == [
        {"op": OP, "page": 2, "done": 3},
        {"op": OP, "page": 3, "done": 6},
    ]
    assert lines[-1] == {"type": "done"}

    before = route.call_count
    resumed = await run(cursor=checkpoints(lines)[0])
    assert [c.request.url.params["page"] for c in route.calls][before:] == ["2", "3"]
    assert [i["title"] for i in items(resumed)] == [i["title"] for i in items(lines)[3:]]
    assert [line["done"] for line in resumed if line["type"] == "progress"] == [6, 9]


@respx.mock
@pytest.mark.parametrize("collection", ["missing", None, {}, {"audiobooks": [], "page": 1, "total_pages": 0}])
async def test_librofm_wishlist_missing_on_page_1_is_empty(collection: object) -> None:
    body: dict[str, Any] = {} if collection == "missing" else {"audiobook_collection": collection}
    route = respx.get(URL).respond(200, json=body)
    lines = await run()
    assert items(lines) == []
    assert lines[-1] == {"type": "done"}
    assert route.call_count == 1


@respx.mock
async def test_librofm_wishlist_missing_on_later_page_errors() -> None:
    bodies = {"1": page_body(1, 2), "2": {"user_info": {}}}
    respx.get(URL).mock(side_effect=lambda request: by_page(request, bodies))
    lines = await run()
    assert len(items(lines)) == 3  # page 1 was streamed and checkpointed; the client resumes from there
    assert decode_b64_json(checkpoints(lines)[-1]) == {"op": OP, "page": 2, "done": 3}
    assert lines[-1] == {
        "type": "error",
        "code": "upstream_error",
        "message": "Libro.fm returned an unexpected response",
        "retryable": True,
    }


@respx.mock
@pytest.mark.parametrize("body", ["not json", '{"audiobook_collection": {"audiobooks": "x", "total_pages": 1}}'])
async def test_librofm_wishlist_unexpected_body_is_error(body: str) -> None:
    respx.get(URL).respond(200, text=body)
    lines = await run()
    assert lines[-1]["type"] == "error"
    assert lines[-1]["code"] == "upstream_error"


@respx.mock
@pytest.mark.parametrize("status", [401, 403])
async def test_librofm_wishlist_401_is_auth_expired(status: int) -> None:
    respx.get(URL).respond(status)
    lines = await run()
    assert lines == [
        {"type": "error", "code": "auth_expired", "message": "Libro.fm session expired", "retryable": False}
    ]


@respx.mock
async def test_librofm_wishlist_5xx_is_retryable_error() -> None:
    respx.get(URL).respond(503)
    lines = await run()
    assert lines[-1] == {
        "type": "error",
        "code": "upstream_error",
        "message": "Libro.fm is unavailable",
        "retryable": True,
    }


@respx.mock
async def test_librofm_wishlist_logs_nothing_secret(caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.DEBUG)
    respx.get(URL).respond(401, text="SENTINEL-BODY")
    lines = await run()
    respx.get(URL).respond(200, json=fixture("librofm", "wishlist_page_1"))
    lines += await run()
    assert '"code": "auth_expired"' in logged(caplog)  # the one op log line is there, and carries no values
    assert "FAKE-LIBRO-TOKEN" not in logged(caplog) + str(lines)
    assert "SENTINEL-BODY" not in logged(caplog) + str(lines)
    assert "Sample Title" not in logged(caplog)


def test_librofm_wishlist_registration() -> None:
    spec = lookup(OP, 1)
    assert spec.provider == "librofm"
    assert spec.hosts("us") == frozenset({"libro.fm"})
    assert spec.args.__name__ == "WishlistArgs"


async def test_librofm_wishlist_rejects_args() -> None:
    lines = await run_lines(OP, "librofm", LIBRO_TOKENS, args={"page": 2})
    assert lines == [{"type": "error", "code": "bad_request", "message": "invalid args", "retryable": False}]
