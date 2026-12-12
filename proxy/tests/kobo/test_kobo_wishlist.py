"""`kobo.wishlist`, replaying the recorded wishlist page."""

import copy
import importlib
import json
import logging
import re
import sys
from pathlib import Path
from typing import Any

import httpx
import pytest
import respx
from conftest import GOOD_SESSION, app_client, ndjson, op_body
from op_helpers import KOBO_TOKENS, assert_valid, checkpoints, decode_b64_json, fixture, items, run_lines, types

from dogear_proxy.contracts import WishlistItem
from dogear_proxy.ops.registry import lookup

WISHLIST_URL = "https://storeapi.kobo.com/v1/user/wishlist"
REFRESH_URL = "https://storeapi.kobo.com/v1/auth/refresh"
REFRESHED = {"TokenType": "Bearer", "AccessToken": "FAKE-KOBO-NEW", "RefreshToken": "FAKE-KOBO-ROTATED"}
PAGE = fixture("kobo", "wishlist_page_1")
COVER = "https://cdn.kobo.com/book-images/{}/image.jpg"


async def wishlist(cursor: str | None = None) -> list[dict[str, Any]]:
    return await run_lines("kobo.wishlist", "kobo", KOBO_TOKENS, args={}, cursor=cursor)


def retitled(prefix: str) -> dict[str, Any]:
    """The recorded page with its titles renamed `<prefix> n`, standing in for a page that wasn't recorded."""
    page = copy.deepcopy(PAGE)
    for n, entry in enumerate(page["Items"], start=1):
        for product in entry["ProductMetadata"].values():
            product["Title"] = f"{prefix} {n}"
    return page


def paged(page_index: int, total_pages: int) -> dict[str, Any]:
    return {**retitled(f"Page{page_index}"), "TotalPageCount": total_pages, "CurrentPageIndex": page_index}


def page_indexes(route: respx.Route) -> list[str]:
    return [call.request.url.params["PageIndex"] for call in route.calls]


def by_page(total_pages: int, failing: dict[int, httpx.Response] | None = None) -> Any:
    def side_effect(request: httpx.Request) -> httpx.Response:
        index = int(request.url.params["PageIndex"])
        if failing and index in failing:
            return failing[index]
        return httpx.Response(200, json=paged(index, total_pages))

    return side_effect


@respx.mock
async def test_kobo_wishlist_streams_both_formats() -> None:
    both = copy.deepcopy(PAGE["Items"][0])
    both["ProductMetadata"]["Audiobook"] = {**both["ProductMetadata"]["Book"], "Title": "Both Formats Audio"}
    roles_only = copy.deepcopy(PAGE["Items"][0])
    del roles_only["ProductMetadata"]["Book"]["Contributors"]
    roles_only["ProductMetadata"]["Book"]["ContributorRoles"] = [{"Name": "Role A", "Role": "Author"}, {"Name": "B"}]
    untitled = copy.deepcopy(PAGE["Items"][0])
    untitled["ProductMetadata"]["Book"]["Title"] = ""
    entries = [*PAGE["Items"], both, roles_only, untitled, {"ProductMetadata": None}, "junk"]
    respx.get(WISHLIST_URL).respond(200, json={**PAGE, "Items": entries})
    lines = await wishlist()
    assert_valid(lines, WishlistItem)
    found = items(lines)
    first = PAGE["Items"][0]["ProductMetadata"]["Book"]
    assert found[0] == {
        "retailer": "kobo_ebook",
        "format": "ebook",
        "title": "Sample Title 1",
        "authors": "Sample Contributors 1",
        "ebookAsin": None,
        "audiobookIsbn": None,
        "imageUrl": COVER.format(first["ImageId"]),
    }
    assert [(i["retailer"], i["format"], i["title"]) for i in found] == [
        ("kobo_ebook", "ebook", "Sample Title 1"),
        ("kobo_audiobook", "audiobook", "Sample Title 2"),
        ("kobo_ebook", "ebook", "Sample Title 3"),
        ("kobo_ebook", "ebook", "Sample Title 1"),
        ("kobo_audiobook", "audiobook", "Both Formats Audio"),
        ("kobo_ebook", "ebook", "Sample Title 1"),
    ]
    assert found[-1]["authors"] == "Role A, B"
    assert all(set(i) == set(found[0]) for i in found)  # no prices, although the entries carry them
    assert lines[-2:] == [{"type": "progress", "done": 6}, {"type": "done"}]


@respx.mock
async def test_kobo_wishlist_page_index_from_0_and_page_size_100() -> None:
    route = respx.get(WISHLIST_URL).respond(200, json=PAGE)
    await wishlist()
    request = route.calls[0].request
    assert dict(request.url.params) == {"PageIndex": "0", "PageSize": "100"}
    assert request.headers["accept"] == "application/json"
    assert request.headers["authorization"] == "Bearer FAKE-KOBO-ACCESS"
    assert request.headers["user-agent"].endswith("(Kobo Touch 0373/4.38.23171)")


@respx.mock
async def test_kobo_wishlist_stops_at_total_page_count() -> None:
    route = respx.get(WISHLIST_URL).mock(side_effect=by_page(total_pages=3))
    lines = await wishlist()
    assert page_indexes(route) == ["0", "1", "2"]
    assert len(items(lines)) == 9
    assert types(lines)[-1] == "done"


@respx.mock
async def test_kobo_wishlist_stops_at_an_empty_page_or_missing_count() -> None:
    route = respx.get(WISHLIST_URL).respond(200, json={**PAGE, "Items": [], "TotalPageCount": 5})
    assert types(await wishlist()) == ["progress", "done"]
    assert page_indexes(route) == ["0"]
    route.reset()
    route.respond(200, json={k: v for k, v in PAGE.items() if k != "TotalPageCount"})
    await wishlist()
    assert page_indexes(route) == ["0"]


@respx.mock
@pytest.mark.parametrize("status", [500, 503, 429, 404])
async def test_kobo_wishlist_non_2xx_page_errors(status: int) -> None:
    respx.get(WISHLIST_URL).mock(side_effect=by_page(total_pages=2, failing={1: httpx.Response(status)}))
    lines = await wishlist()
    assert types(lines) == ["item"] * 3 + ["progress", "checkpoint", "error"]
    assert lines[-1] == {"type": "error", "code": "upstream_error", "message": "Kobo is unavailable", "retryable": True}


@respx.mock
async def test_kobo_wishlist_unreadable_page_errors() -> None:
    respx.get(WISHLIST_URL).respond(200, text="<html>")
    lines = await wishlist()
    assert lines[-1]["code"] == "upstream_error"


@respx.mock
async def test_kobo_wishlist_refresh_emits_tokens_first() -> None:
    refresh = respx.post(REFRESH_URL).respond(200, json=REFRESHED)
    route = respx.get(WISHLIST_URL).mock(side_effect=[httpx.Response(401), httpx.Response(200, json=PAGE)])
    lines = await wishlist()
    assert types(lines) == ["tokens"] + ["item"] * 3 + ["progress", "done"]
    assert lines[0]["provider"] == "kobo"
    assert lines[0]["tokens"]["accessToken"] == "FAKE-KOBO-NEW"
    assert lines[0]["tokens"]["refreshToken"] == "FAKE-KOBO-ROTATED"
    assert refresh.call_count == 1
    assert route.calls[1].request.headers["authorization"] == "Bearer FAKE-KOBO-NEW"


@respx.mock
async def test_kobo_wishlist_second_401_is_auth_expired() -> None:
    respx.post(REFRESH_URL).respond(200, json=REFRESHED)
    respx.get(WISHLIST_URL).respond(401)
    lines = await wishlist()
    assert types(lines) == ["tokens", "error"]
    assert lines[-1] == {"type": "error", "code": "auth_expired", "message": "Kobo session expired", "retryable": False}


@respx.mock
async def test_kobo_wishlist_resumes_from_cursor() -> None:
    route = respx.get(WISHLIST_URL).mock(side_effect=by_page(total_pages=2))
    cursor = checkpoints(await wishlist())[0]
    assert decode_b64_json(cursor) == {"op": "kobo.wishlist", "page": 1, "done": 3}
    route.reset()
    lines = await wishlist(cursor)
    assert page_indexes(route) == ["1"]
    assert [i["title"] for i in items(lines)] == ["Page1 1", "Page1 2", "Page1 3"]
    assert lines[-2:] == [{"type": "progress", "done": 6}, {"type": "done"}]


async def test_kobo_wishlist_takes_no_args() -> None:
    lines = await run_lines("kobo.wishlist", "kobo", KOBO_TOKENS, args={"unexpectedArg": 1})
    assert lines == [{"type": "error", "code": "bad_request", "message": "invalid args", "retryable": False}]


def test_kobo_wishlist_spec() -> None:
    spec = lookup("kobo.wishlist", 1)
    assert spec.provider == "kobo"
    assert spec.hosts("us") == frozenset({"storeapi.kobo.com"})


@respx.mock
async def test_kobo_wishlist_logs_nothing_secret(caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.DEBUG)
    respx.post(REFRESH_URL).respond(200, json=REFRESHED)
    respx.get(WISHLIST_URL).mock(
        side_effect=[
            httpx.Response(401),
            httpx.Response(200, json=paged(0, 2)),
            httpx.Response(503, text="SENTINEL"),
        ]
    )
    body = op_body("kobo.wishlist", args={}, tokens={"kobo": KOBO_TOKENS})
    async with app_client() as client:
        resp = await client.post("/v1/op", json=body, headers={"x-dogear-session": GOOD_SESSION})
    lines = ndjson(resp)
    assert lines[-1]["code"] == "upstream_error"
    for secret in ("FAKE-KOBO", "FAKE-USER", "SENTINEL", "Page0", "Sample Contributors"):
        assert secret not in caplog.text


# --- fix round 1: the wishlist recording keeps no quasi-identifiers -------------------------------------------------


def _recorder() -> Any:
    scripts = str(Path(__file__).resolve().parents[2] / "scripts")
    if scripts not in sys.path:
        sys.path.insert(0, scripts)
    return importlib.import_module("recorders.kobo")


def test_recorder_scrubs_quasi_identifiers() -> None:
    # Every value here is made up (11/22/55, 12.34, 4321, ...): none comes from a recording.
    raw = {
        "DateAdded": "2011-11-11T11:11:11.1111111Z",
        "ProductMetadata": {
            "Book": {
                "Title": "kept for the sanitizer",
                "RatingHistogram": {"1": 11, "2": 22, "5": 55},
                "LifeCycleDates": {"ActivationDate": "2022-02-22T22:22:22.2222222Z"},
                "Price": {"Currency": "USD", "Price": 12.34},
                "WasPrice": 0,
                "LovePrice": {"Price": -1},
                "LovePointsPrice": 4321,
                "LoveSavings": 5.67,
                "Rating": 1.23,
            }
        },
    }
    scrubbed = _recorder().scrub_quasi_identifiers(raw)
    assert scrubbed == {
        "DateAdded": "2000-01-01T00:00:00.0000000Z",
        "ProductMetadata": {
            "Book": {
                "Title": "kept for the sanitizer",
                "RatingHistogram": {"1": 1, "2": 1, "5": 1},
                "LifeCycleDates": {"ActivationDate": "2000-01-01T00:00:00.0000000Z"},
                "Price": {"Currency": "USD", "Price": 9.99},
                "WasPrice": 0,
                "LovePrice": {"Price": -1},
                "LovePointsPrice": 1000,
                "LoveSavings": 9.99,
                "Rating": 1.23,  # the generic sanitizer replaces ratings
            }
        },
    }


def test_committed_wishlist_fixture_is_scrubbed() -> None:
    text = json.dumps(PAGE)
    for stamp in re.findall(r"\d{4}-\d{2}-\d{2}T[\d:.]+", text):
        assert set(stamp.replace("2000-01-01T", "")) <= set("0:."), "a real timestamp survived"
    for entry in PAGE["Items"]:
        for product in entry["ProductMetadata"].values():
            assert set(product.get("RatingHistogram", {}).values()) <= {1}
            for name in ("Price", "LovePrice"):
                if isinstance(product.get(name), dict):
                    assert product[name]["Price"] in (9.99, 0, -1)
