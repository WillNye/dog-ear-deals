"""`audible.search`: one paced, signed catalog search per book, reported as a `PriceOutcome`."""

import asyncio
import copy
import json
import logging
from typing import Any

import httpx
import pytest
import respx
from conftest import GOOD_SESSION, app_client, ndjson, op_body
from op_helpers import (
    AMAZON_TOKENS,
    KEY_PEM,
    FakeTime,
    assert_valid,
    checkpoints,
    decode_b64_json,
    fixture,
    items,
    run_lines,
    types,
    warnings,
)

from dogear_proxy.contracts import PriceOutcome
from dogear_proxy.http_client import HttpClient
from dogear_proxy.matching import normalized_title
from dogear_proxy.ops import audible_ops
from dogear_proxy.ops.batch import args_fingerprint, encode_batch_cursor
from dogear_proxy.ops.registry import lookup
from dogear_proxy.schemas import OpRequest
from dogear_proxy.stream import run_op

SEARCH_URL = "https://api.audible.com/1.0/catalog/products"
TOKEN_URL = "https://api.amazon.com/auth/token"
OP = "audible.search"
# Every token value, including the device's private key (a line of its PEM body) and serial.
SECRETS = (
    "FAKE-ADP-TOKEN",
    "FAKE-OLD",
    "FAKE-NEW",
    "FAKE-REFRESH",
    "FAKE-SESSION-ID",
    KEY_PEM.splitlines()[1],
    AMAZON_TOKENS["deviceSerial"],
)
RESPONSE_GROUPS = (
    "contributors, media, price, product_attrs, product_desc, product_extended_attrs, product_plan_details, "
    "product_plans"
)


def search_page(n: int = 1) -> dict[str, Any]:
    return copy.deepcopy(fixture("audible", f"search_page_{n}"))


def product(n: int = 1, index: int = 0) -> dict[str, Any]:
    return search_page(n)["products"][index]


def book(key: str, p: dict[str, Any]) -> dict[str, str]:
    return {"key": key, "title": p["title"], "authors": ", ".join(a["name"] for a in p.get("authors") or [])}


def body_of(*products: dict[str, Any]) -> dict[str, Any]:
    return {**search_page(1), "products": list(products), "total_results": len(products)}


def by_title(responses: dict[str, httpx.Response | list[httpx.Response]]) -> list[str]:
    """Answer each request by its `title` param (a list is consumed in order); returns the titles requested."""
    requested: list[str] = []

    def side_effect(request: httpx.Request) -> httpx.Response:
        title = request.url.params["title"]
        requested.append(title)
        answer = responses[title]
        return answer.pop(0) if isinstance(answer, list) else answer

    respx.get(SEARCH_URL).mock(side_effect=side_effect)
    return requested


def priced(lines: list[dict[str, Any]]) -> dict[str, dict[str, Any]]:
    return {item["key"]: item for item in items(lines)}


@respx.mock
async def test_audible_search_priced_from_fixture() -> None:
    p = product()
    route = respx.get(SEARCH_URL).respond(200, json=search_page(1))
    lines = await run_lines(OP, "amazon", AMAZON_TOKENS, args={"books": [book("b1", p)]})
    assert_valid(lines, PriceOutcome)
    assert route.call_count == 1
    price = p["price"]
    assert price["list_price"]["currency_code"] == "USD"  # the recorded response names its currency
    assert items(lines) == [
        {
            "key": "b1",
            "retailer": "audible",
            "format": "audiobook",
            "status": "priced",
            "reason": None,
            "currency": "USD",
            "listPrice": round(price["list_price"]["base"] * 100),
            "currentPrice": round(price["lowest_price"]["base"] * 100),
            "altPrice": round(price["ws4v_upsell_price"]["base"] * 100),
            "plusCatalog": False,
            "productUrl": f"https://www.audible.com/pd/{p['asin']}",
            "imageUrl": p["product_images"]["500"],
        }
    ]
    assert types(lines)[-3:] == ["progress", "checkpoint", "done"]
    assert lines[-1] == {"type": "done"}


@respx.mock
async def test_audible_search_request_shape() -> None:
    route = respx.get(SEARCH_URL).respond(200, json=search_page(1))
    query = {"key": "b1", "title": "Dune: Book One (Unabridged)", "authors": "Frank Herbert, Brian Herbert"}
    await run_lines(OP, "amazon", AMAZON_TOKENS, args={"books": [query]})
    request = route.calls.last.request
    assert list(request.url.params.multi_items()) == [
        ("num_results", "50"),
        ("author", "Frank Herbert, Brian Herbert"),
        ("title", normalized_title("Dune: Book One (Unabridged)")),
        ("response_groups", RESPONSE_GROUPS),
    ]
    assert request.url.params["title"] == "Dune"
    assert request.method == "GET"
    assert request.headers["x-adp-token"] == "FAKE-ADP-TOKEN"
    assert request.headers["x-adp-signature"]
    assert "cookie" not in request.headers
    assert "x-access-token" not in request.headers


@respx.mock
async def test_audible_search_ws4v_optional() -> None:
    p = product()
    del p["price"]["ws4v_upsell_price"]
    respx.get(SEARCH_URL).respond(200, json=body_of(p))
    lines = await run_lines(OP, "amazon", AMAZON_TOKENS, args={"books": [book("b1", p)]})
    assert_valid(lines, PriceOutcome)
    (item,) = items(lines)
    assert item["status"] == "priced"
    assert item["altPrice"] is None
    assert item["currentPrice"] == round(p["price"]["lowest_price"]["base"] * 100)


@respx.mock
async def test_audible_search_no_whispersync_in_canada() -> None:
    p = product()
    for kind in ("list_price", "lowest_price", "ws4v_upsell_price"):
        p["price"][kind]["currency_code"] = "CAD"
    route = respx.get("https://api.audible.ca/1.0/catalog/products").respond(200, json=body_of(p))
    lines = await run_lines(
        OP, "amazon", {**AMAZON_TOKENS, "locale": "ca"}, args={"books": [book("b1", p)]}, locale="ca"
    )
    assert_valid(lines, PriceOutcome)
    assert route.call_count == 1
    (item,) = items(lines)
    assert item["status"] == "priced"
    assert item["currency"] == "CAD"
    assert item["altPrice"] is None
    assert item["productUrl"] == f"https://www.audible.ca/pd/{p['asin']}"


@respx.mock
async def test_audible_search_currency_falls_back_to_region() -> None:
    p = product()
    del p["price"]["list_price"]["currency_code"]
    respx.get("https://api.audible.co.uk/1.0/catalog/products").respond(200, json=body_of(p))
    lines = await run_lines(
        OP, "amazon", {**AMAZON_TOKENS, "locale": "uk"}, args={"books": [book("b1", p)]}, locale="uk"
    )
    assert items(lines)[0]["currency"] == "GBP"


@respx.mock
async def test_audible_search_minerva_sets_plus_catalog() -> None:
    p = product()
    p["plans"] = [{"plan_name": "SpecialBenefit"}, {"plan_name": "US Minerva"}]
    respx.get(SEARCH_URL).respond(200, json=body_of(p))
    lines = await run_lines(OP, "amazon", AMAZON_TOKENS, args={"books": [book("b1", p)]})
    assert_valid(lines, PriceOutcome)
    (item,) = items(lines)
    assert item["plusCatalog"] is True
    assert item["currentPrice"] == round(p["price"]["lowest_price"]["base"] * 100)  # memberships are the site's job


@respx.mock
async def test_audible_search_plan_without_name_is_ignored() -> None:
    p = product()
    p["plans"] = [{"plan_name": None}, {}, "not a plan", {"plan_name": 7}]
    respx.get(SEARCH_URL).respond(200, json=body_of(p))
    lines = await run_lines(OP, "amazon", AMAZON_TOKENS, args={"books": [book("b1", p)]})
    (item,) = items(lines)
    assert item["status"] == "priced"
    assert item["plusCatalog"] is False


@respx.mock
async def test_audible_search_unknown_not_found() -> None:
    respx.get(SEARCH_URL).respond(200, json=body_of())
    lines = await run_lines(OP, "amazon", AMAZON_TOKENS, args={"books": [book("b1", product())]})
    assert_valid(lines, PriceOutcome)
    assert items(lines) == [
        {
            "key": "b1",
            "retailer": "audible",
            "format": "audiobook",
            "status": "unknown",
            "reason": "not_found",
            "currency": None,
            "listPrice": None,
            "currentPrice": None,
            "altPrice": None,
            "plusCatalog": None,
            "productUrl": None,
            "imageUrl": None,
        }
    ]


@respx.mock
async def test_audible_search_unknown_no_match() -> None:
    respx.get(SEARCH_URL).respond(200, json=search_page(1))
    query = {"key": "b1", "title": "A Book Nobody Recorded", "authors": "Sample Name 2"}
    lines = await run_lines(OP, "amazon", AMAZON_TOKENS, args={"books": [query]})
    assert_valid(lines, PriceOutcome)
    assert [(i["status"], i["reason"]) for i in items(lines)] == [("unknown", "no_match")]


@respx.mock
async def test_audible_search_product_without_price_passes_to_next() -> None:
    page = search_page(1)
    first, second = page["products"][1], page["products"][2]
    assert first["title"] == second["title"]  # the recording has two editions with the same title
    del first["price"]["lowest_price"]
    respx.get(SEARCH_URL).respond(200, json=page)
    lines = await run_lines(OP, "amazon", AMAZON_TOKENS, args={"books": [book("b1", first)]})
    assert_valid(lines, PriceOutcome)
    (item,) = items(lines)
    assert item["status"] == "priced"
    assert item["productUrl"].endswith(second["asin"])
    assert item["listPrice"] == round(second["price"]["list_price"]["base"] * 100)


@respx.mock
async def test_audible_search_title_match_with_empty_price_is_no_offer() -> None:
    unpriced = product()
    unpriced["price"] = {}  # Audible sends this for catalog entries it doesn't sell
    respx.get(SEARCH_URL).respond(200, json=body_of(unpriced))
    lines = await run_lines(OP, "amazon", AMAZON_TOKENS, args={"books": [book("b1", unpriced)]})
    assert_valid(lines, PriceOutcome)
    assert [(i["status"], i["reason"]) for i in items(lines)] == [("skip", "no_offer")]


@respx.mock
async def test_audible_search_unpriced_match_among_other_titles_is_no_offer() -> None:
    page = search_page(1)
    matched = page["products"][0]
    del matched["price"]["list_price"]
    respx.get(SEARCH_URL).respond(200, json=page)
    lines = await run_lines(OP, "amazon", AMAZON_TOKENS, args={"books": [book("b1", matched)]})
    assert [(i["status"], i["reason"]) for i in items(lines)] == [("skip", "no_offer")]


@respx.mock
@pytest.mark.parametrize("bad", ["12.99", None, True, -1, "NaN"])
async def test_audible_search_unusable_base_is_passed_over(bad: object) -> None:
    """An unusable price never becomes a price (least of all 0): the match is passed over and reported as no offer."""
    p = product()
    p["price"]["list_price"]["base"] = bad
    respx.get(SEARCH_URL).respond(200, json=body_of(p))
    lines = await run_lines(OP, "amazon", AMAZON_TOKENS, args={"books": [book("b1", p)]})
    assert_valid(lines, PriceOutcome)
    assert [(i["status"], i["reason"], i["currentPrice"]) for i in items(lines)] == [("skip", "no_offer", None)]


@respx.mock
@pytest.mark.parametrize("title", ["(Untitled)", ": A Novel"])
async def test_empty_normalized_title_audible_no_request(title: str) -> None:
    route = respx.get(SEARCH_URL).respond(200, json=search_page(1))
    lines = await run_lines(OP, "amazon", AMAZON_TOKENS, args={"books": [{"key": "b1", "title": title, "authors": ""}]})
    assert_valid(lines, PriceOutcome)
    assert route.call_count == 0
    assert [(i["status"], i["reason"]) for i in items(lines)] == [("unknown", "no_match")]


@respx.mock
async def test_audible_search_backoff_then_success() -> None:
    p = product()
    route = respx.get(SEARCH_URL).mock(side_effect=[httpx.Response(503), httpx.Response(200, json=search_page(1))])
    time = FakeTime()
    lines = await run_lines(OP, "amazon", AMAZON_TOKENS, args={"books": [book("b1", p)]}, time=time)
    assert route.call_count == 2
    assert 1.0 in time.sleeps
    assert items(lines)[0]["status"] == "priced"
    assert warnings(lines) == []
    assert lines[-1]["type"] == "done"


@respx.mock
async def test_audible_search_throttle_exhausted_skips_rest_once(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(audible_ops, "AUDIBLE_SEARCH_CONCURRENCY", 1)
    route = respx.get(SEARCH_URL).respond(503, json={"secret": "SENTINEL-BODY"})
    books = [book(f"b{i}", product(1, i)) for i in range(3)]
    lines = await run_lines(OP, "amazon", AMAZON_TOKENS, args={"books": books})
    assert_valid(lines, PriceOutcome)
    assert route.call_count == 4  # PACE_ATTEMPTS for the first book, none for the rest
    assert [(i["key"], i["status"], i["reason"]) for i in items(lines)] == [
        ("b0", "skip", "throttled"),
        ("b1", "skip", "throttled"),
        ("b2", "skip", "throttled"),
    ]
    assert [w["code"] for w in warnings(lines)] == ["throttled"]
    assert warnings(lines)[0]["message"] == "Audible is throttling requests; skipping the remaining Audible lookups."
    assert lines[-1]["type"] == "done"
    assert lines[-1]["retryAfterMs"] > 0
    assert "SENTINEL-BODY" not in json.dumps(lines)


@respx.mock
async def test_audible_search_throttle_exhausted_concurrently_warns_once() -> None:
    respx.get(SEARCH_URL).respond(429)
    books = [book(f"b{i}", product(1, i)) for i in range(3)]
    lines = await run_lines(OP, "amazon", AMAZON_TOKENS, args={"books": books})
    assert sorted((i["status"], i["reason"]) for i in items(lines)) == [("skip", "throttled")] * 3
    assert [w["code"] for w in warnings(lines)] == ["throttled"]
    assert lines[-1]["retryAfterMs"] > 0


@respx.mock
async def test_audible_search_rejection_refreshes_once_tokens_first() -> None:
    refresh = respx.post(TOKEN_URL).respond(200, json={"access_token": "Atna|FAKE-NEW", "expires_in": 3600})
    p0, p1 = product(1, 0), product(1, 1)
    route = respx.get(SEARCH_URL).mock(
        side_effect=[
            httpx.Response(401),
            httpx.Response(200, json=search_page(1)),
            httpx.Response(200, json=search_page(1)),
        ]
    )
    lines = await run_lines(OP, "amazon", AMAZON_TOKENS, args={"books": [book("b0", p0), book("b1", p1)]})
    assert_valid(lines, PriceOutcome)
    assert refresh.call_count == 1
    assert route.call_count == 3
    assert types(lines).count("tokens") == 1
    assert types(lines).index("tokens") < types(lines).index("item")
    assert lines[types(lines).index("tokens")]["tokens"]["accessToken"] == "Atna|FAKE-NEW"
    assert {k: v["status"] for k, v in priced(lines).items()} == {"b0": "priced", "b1": "priced"}


@respx.mock
@pytest.mark.parametrize("status", [401, 403])
async def test_audible_search_concurrent_rejections_refresh_once(status: int) -> None:
    """Two requests in flight with the old tokens are both rejected: one refresh, both retried."""
    refresh = respx.post(TOKEN_URL).respond(200, json={"access_token": "Atna|FAKE-NEW", "expires_in": 3600})
    p0, p1 = product(1, 0), product(1, 1)
    both_sent = asyncio.Event()
    seen: list[str] = []

    async def side_effect(request: httpx.Request) -> httpx.Response:
        seen.append(request.url.params["title"])
        if len(seen) <= 2:  # the first two requests: hold the first until the second is in flight
            if len(seen) == 2:
                both_sent.set()
            await both_sent.wait()
            return httpx.Response(status)
        return httpx.Response(200, json=search_page(1))

    respx.get(SEARCH_URL).mock(side_effect=side_effect)
    lines = await run_lines(OP, "amazon", AMAZON_TOKENS, args={"books": [book("b0", p0), book("b1", p1)]})
    assert_valid(lines, PriceOutcome)
    assert refresh.call_count == 1
    assert len(seen) == 4
    assert types(lines).count("tokens") == 1
    assert types(lines).index("tokens") < types(lines).index("item")
    assert {k: v["status"] for k, v in priced(lines).items()} == {"b0": "priced", "b1": "priced"}


@respx.mock
async def test_audible_search_rejection_after_refresh_is_auth_expired() -> None:
    respx.post(TOKEN_URL).respond(200, json={"access_token": "Atna|FAKE-NEW", "expires_in": 3600})
    respx.get(SEARCH_URL).respond(401)
    lines = await run_lines(OP, "amazon", AMAZON_TOKENS, args={"books": [book("b0", product())]})
    assert lines[-1] == {
        "type": "error",
        "code": "auth_expired",
        "message": "Amazon session expired",
        "retryable": False,
    }


@respx.mock
async def test_audible_search_5xx_one_book_skip_others_priced() -> None:
    p0, p1, p2 = (product(1, 0), product(2, 0), product(3, 0))
    by_title(
        {
            p0["title"]: httpx.Response(200, json=search_page(1)),
            p1["title"]: httpx.Response(500, json={"secret": "SENTINEL-BODY"}),
            p2["title"]: httpx.Response(200, json=search_page(3)),
        }
    )
    lines = await run_lines(
        OP, "amazon", AMAZON_TOKENS, args={"books": [book("b0", p0), book("b1", p1), book("b2", p2)]}
    )
    assert_valid(lines, PriceOutcome)
    outcomes = {k: (v["status"], v["reason"]) for k, v in priced(lines).items()}
    assert outcomes == {"b0": ("priced", None), "b1": ("skip", "unavailable"), "b2": ("priced", None)}
    assert lines[-1] == {"type": "done"}
    assert "SENTINEL-BODY" not in json.dumps(lines)


@respx.mock
@pytest.mark.parametrize(
    "response",
    [
        httpx.ConnectError("boom"),
        httpx.Response(200, text="<html>not json</html>"),
        httpx.Response(200, json=["not", "an", "object"]),
        httpx.Response(200, json={"products": "not a list"}),
        httpx.Response(404),
    ],
)
async def test_audible_search_bad_responses_are_skip_unavailable(response: Any) -> None:
    respx.get(SEARCH_URL).mock(side_effect=[response])
    lines = await run_lines(OP, "amazon", AMAZON_TOKENS, args={"books": [book("b0", product())]})
    assert_valid(lines, PriceOutcome)
    assert [(i["status"], i["reason"]) for i in items(lines)] == [("skip", "unavailable")]
    assert lines[-1] == {"type": "done"}


@respx.mock
async def test_audible_search_resumes_with_pace(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(audible_ops, "AUDIBLE_SEARCH_CONCURRENCY", 1)
    books = [book("b0", product(1, 0)), book("b1", product(2, 0)), book("b2", product(3, 0))]
    requested = by_title(
        {
            books[1]["title"]: httpx.Response(200, json=search_page(2)),
            books[2]["title"]: httpx.Response(200, json=search_page(3)),
        }
    )
    cursor = encode_batch_cursor(OP, 1, args_fingerprint([b["key"] for b in books]), {"paceMs": 2000})
    time = FakeTime()
    lines = await run_lines(OP, "amazon", AMAZON_TOKENS, args={"books": books}, cursor=cursor, time=time)
    assert requested == [books[1]["title"], books[2]["title"]]
    assert time.sleeps == [2.0]
    assert [i["key"] for i in items(lines)] == ["b1", "b2"]
    states = [decode_b64_json(c)["state"] for c in checkpoints(lines)]
    assert all(set(state) == {"paceMs"} for state in states)
    assert lines[-1]["type"] == "done"


@respx.mock
async def test_audible_search_checkpoint_carries_pace_after_throttling() -> None:
    respx.get(SEARCH_URL).mock(side_effect=[httpx.Response(503), httpx.Response(200, json=search_page(1))])
    lines = await run_lines(OP, "amazon", AMAZON_TOKENS, args={"books": [book("b0", product())]})
    state = decode_b64_json(checkpoints(lines)[-1])["state"]
    assert state["paceMs"] == 900  # 0.5 s doubled on the 503, eased ×0.9 on the success
    assert lines[-1]["retryAfterMs"] == 900


@respx.mock
async def test_audible_search_pacer_past_deadline_ends_with_more() -> None:
    """A paced wait that would pass the budget ends the call with `done`+`more`, not an error (review M3)."""
    books = [book(f"b{i}", product(1, 0)) for i in range(10)]
    for i, b in enumerate(books):
        b["key"] = f"b{i}"
    respx.get(SEARCH_URL).respond(200, json=search_page(1))
    cursor = encode_batch_cursor(OP, 0, args_fingerprint([b["key"] for b in books]), {"paceMs": 16000})
    time = FakeTime()
    req = OpRequest.model_validate(
        {
            "op": OP,
            "v": 1,
            "locale": "us",
            "cursor": cursor,
            "args": {"books": books},
            "tokens": {"amazon": AMAZON_TOKENS},
        }
    )
    chunks = [c async for c in run_op(lookup(OP, 1), req, HttpClient, budget_s=40, clock=time.clock, sleep=time.sleep)]
    lines = [json.loads(c) for c in chunks]
    assert lines[-1]["type"] == "done"
    assert lines[-1]["state"] == {"more": True}
    assert lines[-1]["retryAfterMs"] > 0
    done_keys = [i["key"] for i in items(lines)]
    assert 0 < len(done_keys) < len(books)
    last = decode_b64_json(checkpoints(lines)[-1])
    assert last["index"] == len(done_keys)


async def test_audible_search_br_is_bad_request() -> None:
    lines = await run_lines(
        OP, "amazon", {**AMAZON_TOKENS, "locale": "br"}, args={"books": [book("b0", product())]}, locale="br"
    )
    assert lines == [{"type": "error", "code": "bad_request", "message": "unsupported locale", "retryable": False}]


async def test_audible_search_needs_books() -> None:
    lines = await run_lines(OP, "amazon", AMAZON_TOKENS, args={"books": []})
    assert lines == [{"type": "error", "code": "bad_request", "message": "invalid args", "retryable": False}]


@respx.mock
async def test_audible_search_cursor_for_other_books_is_rejected() -> None:
    route = respx.get(SEARCH_URL).respond(200, json=search_page(1))
    cursor = encode_batch_cursor(OP, 1, args_fingerprint(["other"]), {"paceMs": 500})
    lines = await run_lines(OP, "amazon", AMAZON_TOKENS, args={"books": [book("b0", product())]}, cursor=cursor)
    assert lines == [{"type": "error", "code": "bad_request", "message": "invalid cursor", "retryable": False}]
    assert route.call_count == 0


@respx.mock
async def test_audible_search_logs_nothing_secret(caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.DEBUG)
    respx.post(TOKEN_URL).respond(200, json={"access_token": "Atna|FAKE-NEW", "expires_in": 3600})
    p0, p1 = product(1, 0), product(2, 0)
    by_title(
        {
            p0["title"]: httpx.Response(200, json=search_page(1)),
            p1["title"]: httpx.Response(500, json={"secret": "SENTINEL-BODY"}),
        }
    )
    tokens = {**AMAZON_TOKENS, "accessTokenExpiresMs": 0}
    async with app_client() as client:
        resp = await client.post(
            "/v1/op",
            json=op_body(OP, args={"books": [book("b0", p0), book("b1", p1)]}, tokens={"amazon": tokens}),
            headers={"x-dogear-session": GOOD_SESSION},
        )
    lines = ndjson(resp)
    assert lines[-1]["type"] == "done"
    for secret in (*SECRETS, "SENTINEL-BODY"):
        assert secret not in caplog.text


# --- translated editions --------------------------------------------------------------------------------------------


def edition(
    language: str | None, lowest: float, *, title: str | None = None, asin: str = "B0TEST0001"
) -> dict[str, Any]:
    """The first recorded product as an edition in `language` (None: no field), priced `lowest`."""
    p = product()
    if language is None:
        p.pop("language", None)
    else:
        p["language"] = language
    p["price"]["lowest_price"]["base"] = lowest
    p["asin"] = asin
    if title is not None:
        p["title"] = title
    return p


@respx.mock
async def test_audible_search_skips_a_translated_edition_listed_first() -> None:
    spanish = edition("spanish", 3.99, asin="B0TEST0009")
    english = edition("english", 14.99)
    respx.get(SEARCH_URL).respond(200, json=body_of(spanish, english))
    (item,) = items(await run_lines(OP, "amazon", AMAZON_TOKENS, args={"books": [book("b1", english)]}))
    assert (item["status"], item["currentPrice"]) == ("priced", 1499)
    assert item["productUrl"].endswith("B0TEST0001")


@respx.mock
async def test_audible_search_only_translated_editions_is_no_match() -> None:
    spanish = edition("spanish", 3.99)
    respx.get(SEARCH_URL).respond(200, json=body_of(spanish, edition("hindi", 2.99)))
    lines = await run_lines(OP, "amazon", AMAZON_TOKENS, args={"books": [book("b1", spanish)]})
    assert [(i["status"], i["reason"]) for i in items(lines)] == [("unknown", "no_match")]


@respx.mock
async def test_audible_search_marker_in_title_excludes_too() -> None:
    english = edition("english", 14.99)
    marked = edition(None, 1.99, title=f"{english['title']} (Edición en español)", asin="B0TEST0009")
    respx.get(SEARCH_URL).respond(200, json=body_of(marked, english))
    (item,) = items(await run_lines(OP, "amazon", AMAZON_TOKENS, args={"books": [book("b1", english)]}))
    assert item["currentPrice"] == 1499


@respx.mock
async def test_audible_search_store_language_ranks_before_english() -> None:
    english = edition("english", 4.99, asin="B0TEST0009")
    german = edition("german", 9.99)
    respx.get("https://api.audible.de/1.0/catalog/products").respond(200, json=body_of(english, german))
    tokens = {**AMAZON_TOKENS, "locale": "de"}
    (item,) = items(await run_lines(OP, "amazon", tokens, args={"books": [book("b1", german)]}, locale="de"))
    assert (item["currentPrice"], item["productUrl"]) == (999, "https://www.audible.de/pd/B0TEST0001")
