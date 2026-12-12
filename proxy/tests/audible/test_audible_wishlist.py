"""`audible.wishlist`: the signed wishlist read, 50 per page from page 0."""

import copy
import logging
from typing import Any

import httpx
import pytest
import respx
from conftest import GOOD_SESSION, app_client, ndjson, op_body
from op_helpers import (
    AMAZON_TOKENS,
    KEY_PEM,
    assert_valid,
    checkpoints,
    decode_b64_json,
    fixture,
    items,
    run_lines,
    types,
)

from dogear_proxy.contracts import WishlistItem
from dogear_proxy.retailers import digits_only

WISHLIST_URL = "https://api.audible.com/1.0/wishlist"
TOKEN_URL = "https://api.amazon.com/auth/token"
OP = "audible.wishlist"


def page_0(total_results: int | None = 60) -> dict[str, Any]:
    """The recorded page with the body's total set (60 = two pages of 50)."""
    body = copy.deepcopy(fixture("audible", "wishlist_page_1"))
    if total_results is None:
        body.pop("total_results", None)
    else:
        body["total_results"] = total_results
    return body


def page_1() -> dict[str, Any]:
    """The recorded products retitled, as a second page."""
    body = page_0()
    for product in body["products"]:
        product["title"] = f"Page2 {product['title']}"
    return body


def expected(products: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return [
        WishlistItem(
            retailer="audible",
            format="audiobook",
            title=p["title"],
            authors=", ".join(a["name"] for a in p.get("authors") or []),
            ebook_asin=None,
            audiobook_isbn=digits_only(p.get("isbn")),
            image_url=(p.get("product_images") or {}).get("500"),
        ).model_dump(by_alias=True)
        for p in products
    ]


def two_pages(page1_status: int = 200) -> list[int]:
    requested: list[int] = []

    def side_effect(request: httpx.Request) -> httpx.Response:
        page = int(request.url.params["page"])
        requested.append(page)
        if page == 0:
            return httpx.Response(200, json=page_0())
        if page1_status != 200:
            return httpx.Response(page1_status, json={"secret": "SENTINEL-BODY"})
        return httpx.Response(200, json=page_1())

    respx.get(WISHLIST_URL).mock(side_effect=side_effect)
    return requested


@respx.mock
async def test_audible_wishlist_streams_items() -> None:
    requested = two_pages()
    lines = await run_lines(OP, "amazon", AMAZON_TOKENS, args={})
    assert_valid(lines, WishlistItem)
    assert items(lines) == expected(page_0()["products"]) + expected(page_1()["products"])
    n = len(page_0()["products"])
    assert types(lines) == ["item"] * n + ["progress", "checkpoint"] + ["item"] * n + ["progress", "done"]
    assert decode_b64_json(checkpoints(lines)[0]) == {"op": OP, "page": 1, "done": n}
    assert lines[-1] == {"type": "done"}
    assert [line["total"] for line in lines if line["type"] == "progress"] == [60, 60]
    assert requested == [0, 1]


@respx.mock
async def test_audible_wishlist_first_request_is_page_0_signed() -> None:
    route = respx.get(WISHLIST_URL).respond(200, json=page_0(total_results=3))
    lines = await run_lines(OP, "amazon", AMAZON_TOKENS, args={})
    assert types(lines)[-1] == "done"
    assert route.call_count == 1
    request = route.calls.last.request
    assert request.url.params["page"] == "0"
    assert request.url.params["num_results"] == "50"
    assert request.url.params["response_groups"] == "contributors, product_attrs, product_desc, product_extended_attrs"
    assert request.headers["x-adp-token"] == "FAKE-ADP-TOKEN"
    assert request.headers["x-adp-signature"]


@respx.mock
async def test_audible_wishlist_resumes_from_cursor() -> None:
    requested = two_pages()
    cursor = checkpoints(await run_lines(OP, "amazon", AMAZON_TOKENS, args={}))[0]
    requested.clear()
    lines = await run_lines(OP, "amazon", AMAZON_TOKENS, args={}, cursor=cursor)
    assert requested == [1]
    assert items(lines) == expected(page_1()["products"])
    n = len(page_0()["products"])
    assert [line["done"] for line in lines if line["type"] == "progress"] == [2 * n]


@respx.mock
async def test_audible_wishlist_non_2xx_page_errors() -> None:
    two_pages(page1_status=500)
    lines = await run_lines(OP, "amazon", AMAZON_TOKENS, args={})
    assert items(lines) == expected(page_0()["products"])
    assert lines[-1] == {
        "type": "error",
        "code": "upstream_error",
        "message": "Amazon is unavailable",
        "retryable": True,
    }
    assert "SENTINEL-BODY" not in str(lines)


@respx.mock
async def test_audible_wishlist_refresh_emits_tokens_first() -> None:
    refresh = respx.post(TOKEN_URL).respond(200, json={"access_token": "Atna|FAKE-NEW", "expires_in": 3600})
    respx.get(WISHLIST_URL).respond(200, json=page_0(total_results=3))
    lines = await run_lines(OP, "amazon", {**AMAZON_TOKENS, "accessTokenExpiresMs": 0}, args={})
    assert lines[0]["type"] == "tokens"
    assert lines[0]["provider"] == "amazon"
    assert lines[0]["tokens"]["accessToken"] == "Atna|FAKE-NEW"
    assert types(lines).count("tokens") == 1
    assert types(lines)[-1] == "done"
    assert refresh.call_count == 1


@respx.mock
@pytest.mark.parametrize("status", [401, 403])
async def test_audible_wishlist_rejection_refreshes_once_then_retries(status: int) -> None:
    refresh = respx.post(TOKEN_URL).respond(200, json={"access_token": "Atna|FAKE-NEW", "expires_in": 3600})
    respx.get(WISHLIST_URL).mock(
        side_effect=[httpx.Response(status), httpx.Response(200, json=page_0(total_results=3))]
    )
    lines = await run_lines(OP, "amazon", AMAZON_TOKENS, args={})
    assert types(lines)[0] == "tokens"
    assert items(lines) == expected(page_0()["products"])
    assert refresh.call_count == 1


@respx.mock
async def test_audible_wishlist_isbn_digits_only() -> None:
    body = page_0(total_results=3)
    body["products"][0]["isbn"] = 9780000000001
    body["products"][1]["isbn"] = "978-0-00-000000-2"
    respx.get(WISHLIST_URL).respond(200, json=body)
    lines = await run_lines(OP, "amazon", AMAZON_TOKENS, args={})
    assert [item["audiobookIsbn"] for item in items(lines)][:2] == ["9780000000001", "9780000000002"]


@respx.mock
async def test_audible_wishlist_image_from_product_images_500() -> None:
    body = page_0(total_results=3)
    body["products"][0]["product_images"] = {"500": "https://example.invalid/cover.jpg"}
    respx.get(WISHLIST_URL).respond(200, json=body)
    lines = await run_lines(OP, "amazon", AMAZON_TOKENS, args={})
    assert items(lines)[0]["imageUrl"] == "https://example.invalid/cover.jpg"
    assert items(lines)[1]["imageUrl"] is None


@respx.mock
async def test_audible_wishlist_total_count_header_wins_over_body() -> None:
    requested: list[int] = []

    def side_effect(request: httpx.Request) -> httpx.Response:
        requested.append(int(request.url.params["page"]))
        return httpx.Response(200, json=page_0(total_results=500), headers={"total-count": "3"})

    respx.get(WISHLIST_URL).mock(side_effect=side_effect)
    lines = await run_lines(OP, "amazon", AMAZON_TOKENS, args={})
    assert requested == [0]
    assert [line["total"] for line in lines if line["type"] == "progress"] == [3]


@respx.mock
async def test_audible_wishlist_without_totals_a_full_page_means_more() -> None:
    full = page_0(total_results=None)
    full["products"] = [copy.deepcopy(full["products"][0]) for _ in range(50)]
    short = page_0(total_results=None)
    respx.get(WISHLIST_URL).mock(side_effect=[httpx.Response(200, json=full), httpx.Response(200, json=short)])
    lines = await run_lines(OP, "amazon", AMAZON_TOKENS, args={})
    assert len(items(lines)) == 50 + len(short["products"])
    assert types(lines)[-1] == "done"


async def test_audible_wishlist_takes_no_args() -> None:
    lines = await run_lines(OP, "amazon", AMAZON_TOKENS, args={"unexpectedArg": 1})
    assert lines == [{"type": "error", "code": "bad_request", "message": "invalid args", "retryable": False}]


async def test_audible_wishlist_br_is_bad_request() -> None:
    lines = await run_lines(OP, "amazon", {**AMAZON_TOKENS, "locale": "br"}, args={}, locale="br")
    assert lines == [{"type": "error", "code": "bad_request", "message": "unsupported locale", "retryable": False}]


@respx.mock
async def test_audible_wishlist_logs_nothing_secret(caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.DEBUG)
    respx.post(TOKEN_URL).respond(200, json={"access_token": "Atna|FAKE-NEW", "expires_in": 3600})
    two_pages(page1_status=500)
    tokens = {**AMAZON_TOKENS, "accessTokenExpiresMs": 0}
    async with app_client() as client:
        resp = await client.post(
            "/v1/op",
            json=op_body(OP, args={}, tokens={"amazon": tokens}),
            headers={"x-dogear-session": GOOD_SESSION},
        )
    lines = ndjson(resp)
    assert lines[-1]["type"] == "error"
    device_key_line = KEY_PEM.splitlines()[1]
    secrets = ("FAKE-ADP-TOKEN", "FAKE-OLD", "FAKE-NEW", "FAKE-REFRESH", "FAKE-SESSION-ID", "SENTINEL-BODY")
    for secret in (*secrets, device_key_line, AMAZON_TOKENS["deviceSerial"]):
        assert secret not in caplog.text
