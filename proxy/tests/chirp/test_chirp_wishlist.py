"""`chirp.wishlist` replaying the recorded fixtures (`wishlist_page_*.json`)."""

import json
from typing import Any

import httpx
import pytest
import respx
from op_helpers import CHIRP_TOKENS, FakeTime, assert_valid, checkpoints, decode_b64_json, fixture, run_lines, types

from dogear_proxy.contracts import WishlistItem
from dogear_proxy.ops.common import encode_cursor
from dogear_proxy.ops.registry import lookup
from dogear_proxy.retailers.chirp import CHIRP_UA, WISHLIST_ONLY_ON_SALE

URL = "https://api.chirpbooks.com/api/graphql"
OP = "chirp.wishlist"


async def run(
    tokens: dict[str, Any] | None = CHIRP_TOKENS, cursor: str | None = None, time: FakeTime | None = None
) -> list[dict[str, Any]]:
    return await run_lines(OP, "chirp", tokens, args={}, cursor=cursor, time=time)


def pages(*bodies: Any) -> list[httpx.Response]:
    return [b if isinstance(b, httpx.Response) else httpx.Response(200, json=b) for b in bodies]


@respx.mock
async def test_chirp_wishlist_streams_items_and_state() -> None:
    route = respx.post(URL).mock(
        side_effect=pages(fixture("chirp", "wishlist_page_1"), fixture("chirp", "wishlist_page_2"))
    )
    lines = await run()
    assert types(lines) == ["item", "progress", "checkpoint", "progress", "done"]
    assert lines[0]["data"] == {
        "retailer": "chirp",
        "format": "audiobook",
        "title": "Sample DisplayTitle 1",
        "authors": "Sample Name 1",
        "ebookAsin": None,
        "audiobookIsbn": None,
        "imageUrl": "https://example.invalid/cover.jpg",
    }
    assert_valid(lines, WishlistItem)
    assert lines[1] == {"type": "progress", "done": 1}
    assert decode_b64_json(checkpoints(lines)[0]) == {"op": OP, "page": 2, "done": 1}
    assert lines[-1] == {"type": "done", "state": {"onlyOnSale": WISHLIST_ONLY_ON_SALE}}
    assert WISHLIST_ONLY_ON_SALE is True  # the 2026-12-11 probe found no full-wishlist query
    bodies = [json.loads(call.request.content) for call in route.calls]
    assert [b["variables"] for b in bodies] == [{"page": 1, "pageSize": 15}, {"page": 2, "pageSize": 15}]
    assert {b["operationName"] for b in bodies} == {"FetchWishlistDealAudiobooks"}
    assert 'paginatedItems(filter:\\"currently_promoted\\"' in json.dumps(bodies[0]["query"])
    request = route.calls[0].request
    assert request.headers["authorization"] == "Bearer FAKE-CHIRP-TOKEN"
    assert request.headers["user-agent"] == CHIRP_UA


@respx.mock
async def test_chirp_wishlist_resumes_from_cursor() -> None:
    route = respx.post(URL).mock(side_effect=pages(fixture("chirp", "wishlist_page_2")))
    lines = await run(cursor=encode_cursor(OP, 2, 1))
    assert types(lines) == ["progress", "done"]
    assert lines[0] == {"type": "progress", "done": 1}
    assert json.loads(route.calls[0].request.content)["variables"]["page"] == 2


@respx.mock
async def test_chirp_wishlist_yields_near_budget_with_more() -> None:
    time = FakeTime()

    def side_effect(request: httpx.Request) -> httpx.Response:
        time.now = 290.0  # under the 15 s margin of the 300 s budget once page 1 is back
        return httpx.Response(200, json=fixture("chirp", "wishlist_page_1"))

    respx.post(URL).mock(side_effect=side_effect)
    lines = await run(time=time)
    assert types(lines) == ["item", "progress", "checkpoint", "done"]
    assert lines[-1] == {"type": "done", "state": {"more": True}}


@respx.mock
@pytest.mark.parametrize("status", [500, 502, 429, 404])
async def test_chirp_wishlist_non_2xx_page_errors(status: int) -> None:
    respx.post(URL).mock(
        side_effect=pages(fixture("chirp", "wishlist_page_1"), httpx.Response(status, text="SENTINEL-BODY"))
    )
    lines = await run()
    assert types(lines) == ["item", "progress", "checkpoint", "error"]
    assert lines[-1] == {
        "type": "error",
        "code": "upstream_error",
        "message": "Chirp is unavailable",
        "retryable": True,
    }
    assert "SENTINEL-BODY" not in json.dumps(lines)


@respx.mock
async def test_chirp_wishlist_errors_without_list_are_upstream_error() -> None:
    respx.post(URL).respond(200, json={"data": None, "errors": [{"code": "internal", "message": "SENTINEL-BODY"}]})
    lines = await run()
    assert lines == [{"type": "error", "code": "upstream_error", "message": "Chirp is unavailable", "retryable": True}]


@respx.mock
@pytest.mark.parametrize(
    "response",
    [
        httpx.Response(200, json={"errors": [{"code": "token_invalid"}]}),
        httpx.Response(200, json={"data": None, "errors": [{"code": "unauthorized"}]}),
        httpx.Response(401, text="SENTINEL-BODY"),
        httpx.Response(403, text="SENTINEL-BODY"),
    ],
)
async def test_chirp_wishlist_auth_error_is_auth_expired(response: httpx.Response) -> None:
    respx.post(URL).mock(side_effect=[response])
    lines = await run()
    assert lines == [{"type": "error", "code": "auth_expired", "message": "Chirp session expired", "retryable": False}]


@respx.mock
async def test_chirp_wishlist_requires_tokens() -> None:
    route = respx.post(URL).respond(200, json=fixture("chirp", "wishlist_page_1"))
    assert await run(tokens=None) == [
        {"type": "error", "code": "bad_request", "message": "tokens required", "retryable": False}
    ]
    assert await run(tokens={"nope": 1}) == [
        {"type": "error", "code": "bad_request", "message": "invalid tokens", "retryable": False}
    ]
    assert not route.called


def test_chirp_wishlist_registration() -> None:
    spec = lookup(OP, 1)
    assert spec.provider == "chirp"
    assert spec.hosts("us") == frozenset({"api.chirpbooks.com"})
