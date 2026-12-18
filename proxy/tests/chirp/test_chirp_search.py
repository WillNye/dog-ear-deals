"""`chirp.search`: anonymous or signed-in searches priced from the recorded fixtures (`search_page_*.json`)."""

import copy
import json
import logging
from typing import Any

import httpx
import pytest
import respx
from op_helpers import (
    CHIRP_TOKENS,
    FakeTime,
    assert_valid,
    decode_b64_json,
    fixture,
    items,
    run_lines,
    types,
    warnings,
)

from dogear_proxy.contracts import PriceOutcome
from dogear_proxy.ops.batch import args_fingerprint, encode_batch_cursor
from dogear_proxy.ops.registry import lookup
from dogear_proxy.retailers.chirp import AUTH_FALLBACK_MESSAGE, CHIRP_UA

URL = "https://api.chirpbooks.com/api/graphql"
OP = "chirp.search"
# Fixture search_page_1.json: "Sample DisplayTitle 1" by "Sample Name 1", $24.99 now, $44.99 list.
BOOK = {"key": "b1", "title": "Sample DisplayTitle 1", "authors": "Sample Name 1"}


def book(key: str, title: str = "Sample DisplayTitle 1", authors: str = "Sample Name 1") -> dict[str, str]:
    return {"key": key, "title": title, "authors": authors}


def search_args(*books: dict[str, str]) -> dict[str, Any]:
    return {"books": list(books or [BOOK])}


def response_with(*objects: dict[str, Any]) -> dict[str, Any]:
    return {"data": {"audiobooks": {"totalCount": len(objects), "objects": list(objects)}}}


def audiobook(
    title: str = "Sample DisplayTitle 1",
    authors: tuple[str, ...] = ("Sample Name 1",),
    product: dict[str, Any] | None = None,
    url: str | None = "/audiobooks/sample",
) -> dict[str, Any]:
    """A search result shaped like the recorded ones (the first object of search_page_1.json)."""
    obj = copy.deepcopy(fixture("chirp", "search_page_1")["data"]["audiobooks"]["objects"][0])
    obj["displayTitle"] = title
    obj["allAuthors"] = [{"name": name, "slug": "s", "url": "/redacted"} for name in authors]
    obj["url"] = url
    if product is not None:
        obj["currentProduct"] = None if product == {} else {**obj["currentProduct"], **product}
    return obj


def sent(route: respx.Route) -> list[dict[str, Any]]:
    return [json.loads(call.request.content) for call in route.calls]


async def run(
    args: dict[str, Any], tokens: dict[str, Any] | None = None, cursor: str | None = None
) -> list[dict[str, Any]]:
    return await run_lines(OP, "chirp", tokens, args=args, cursor=cursor, time=FakeTime())


@respx.mock
async def test_chirp_search_priced_from_fixture() -> None:
    route = respx.post(URL).respond(200, json=fixture("chirp", "search_page_1"))
    lines = await run(search_args(book("b1", "Sample DisplayTitle 1: A Novel")))
    assert types(lines) == ["item", "progress", "checkpoint", "done"]
    assert lines[-1] == {"type": "done"}
    assert items(lines) == [
        {
            "key": "b1",
            "retailer": "chirp",
            "format": "audiobook",
            "status": "priced",
            "reason": None,
            "currency": "USD",
            "listPrice": 4499,
            "currentPrice": 2499,
            "altPrice": None,
            "plusCatalog": None,
            "productUrl": "https://www.chirpbooks.com/redacted",
            "imageUrl": "https://example.invalid/cover.jpg",
        }
    ]
    assert_valid(lines, PriceOutcome)
    body = sent(route)[0]
    assert body["operationName"] == "AudiobookSearch"
    assert body["variables"] == {
        "query": "Sample DisplayTitle 1",  # the normalized title
        "filter": "all",
        "page": 1,
        "promotionFilter": "default",
    }
    assert "query AudiobookSearch($query:String!" in body["query"]
    request = route.calls[0].request
    assert request.headers["user-agent"] == CHIRP_UA
    assert request.headers["content-type"] == "application/json"
    assert request.headers["accept"] == "application/json"


@respx.mock
async def test_chirp_search_every_recorded_page_prices_its_first_result() -> None:
    for n, title in ((2, "Sample DisplayTitle 4"), (3, "Sample DisplayTitle 6")):
        page = fixture("chirp", f"search_page_{n}")
        first = page["data"]["audiobooks"]["objects"][0]
        authors = ", ".join(a["name"] for a in first["allAuthors"])
        respx.post(URL).respond(200, json=page)
        [outcome] = items(await run(search_args(book("k", title, authors))))
        assert outcome["status"] == "priced"
        assert outcome["currency"] == "USD"
        assert outcome["currentPrice"] > 0
        assert outcome["listPrice"] >= outcome["currentPrice"]


@respx.mock
async def test_chirp_search_absolute_url_kept() -> None:
    respx.post(URL).respond(200, json=response_with(audiobook(url="https://www.chirpbooks.com/audiobooks/x")))
    [outcome] = items(await run(search_args()))
    assert outcome["productUrl"] == "https://www.chirpbooks.com/audiobooks/x"


@respx.mock
async def test_chirp_search_anonymous_sends_no_authorization() -> None:
    route = respx.post(URL).respond(200, json=fixture("chirp", "search_page_1"))
    lines = await run(search_args(), tokens=None)
    assert items(lines)[0]["status"] == "priced"
    assert "authorization" not in route.calls[0].request.headers
    assert warnings(lines) == []


@respx.mock
async def test_chirp_search_with_tokens_sends_bearer() -> None:
    route = respx.post(URL).respond(200, json=fixture("chirp", "search_page_1"))
    lines = await run(search_args(), tokens=CHIRP_TOKENS)
    assert items(lines)[0]["status"] == "priced"
    assert route.calls[0].request.headers["authorization"] == "Bearer FAKE-CHIRP-TOKEN"
    assert warnings(lines) == []


@respx.mock
@pytest.mark.parametrize("rejection", ["token_invalid", "unauthorized", 401])
async def test_chirp_search_rejected_token_falls_back_once(rejection: str | int) -> None:
    calls: list[bool] = []

    def side_effect(request: httpx.Request) -> httpx.Response:
        authed = "authorization" in request.headers
        calls.append(authed)
        if not authed:
            return httpx.Response(200, json=fixture("chirp", "search_page_1"))
        if isinstance(rejection, int):
            return httpx.Response(rejection, text="SENTINEL-BODY")
        return httpx.Response(200, json={"errors": [{"code": rejection, "message": "SENTINEL-BODY"}]})

    respx.post(URL).mock(side_effect=side_effect)
    books = [book(f"b{n}") for n in range(12)]  # more than the concurrency of 10
    lines = await run(search_args(*books), tokens=CHIRP_TOKENS)
    assert warnings(lines) == [{"type": "warning", "code": "auth_expired", "message": AUTH_FALLBACK_MESSAGE}]
    assert sorted(o["key"] for o in items(lines)) == sorted(b["key"] for b in books)
    assert {o["status"] for o in items(lines)} == {"priced"}
    assert lines[-1] == {"type": "done"}
    # Each book sends the token at most once; every book is then searched anonymously. Books started after the
    # rejection never send it.
    assert calls.count(False) == len(books)
    assert 1 <= calls.count(True) <= 10
    first_anonymous = calls.index(False)
    assert True not in calls[first_anonymous:]
    assert "SENTINEL-BODY" not in json.dumps(lines)


@respx.mock
async def test_chirp_search_403_keeps_the_sign_in_when_anonymous_also_fails() -> None:
    """A 403 may be a bot or region block rather than a refused token: the sign-in is dropped only when the anonymous
    retry then succeeds."""
    calls: list[bool] = []

    def side_effect(request: httpx.Request) -> httpx.Response:
        calls.append("authorization" in request.headers)
        return httpx.Response(403, text="SENTINEL-BODY")

    respx.post(URL).mock(side_effect=side_effect)
    lines = await run(search_args(book("a"), book("b")), tokens=CHIRP_TOKENS)
    assert warnings(lines) == []
    assert [(o["status"], o["reason"]) for o in items(lines)] == [("skip", "unavailable")] * 2
    assert calls.count(True) == 2  # each book still sent the token: it was never dropped
    assert lines[-1] == {"type": "done"}


@respx.mock
async def test_chirp_search_403_drops_the_sign_in_when_anonymous_succeeds() -> None:
    def side_effect(request: httpx.Request) -> httpx.Response:
        if "authorization" in request.headers:
            return httpx.Response(403, text="SENTINEL-BODY")
        return httpx.Response(200, json=fixture("chirp", "search_page_1"))

    respx.post(URL).mock(side_effect=side_effect)
    lines = await run(search_args(), tokens=CHIRP_TOKENS)
    assert warnings(lines) == [{"type": "warning", "code": "auth_expired", "message": AUTH_FALLBACK_MESSAGE}]
    assert items(lines)[0]["status"] == "priced"


@respx.mock
async def test_chirp_search_dropped_sign_in_is_carried_in_the_cursor() -> None:
    """Once dropped, the token stays dropped for the rest of the op: the checkpoint state says so, and a continuation
    sends no token and repeats no warning."""

    def side_effect(request: httpx.Request) -> httpx.Response:
        if "authorization" in request.headers:
            return httpx.Response(401)
        return httpx.Response(200, json=fixture("chirp", "search_page_1"))

    route = respx.post(URL).mock(side_effect=side_effect)
    books = [book("a"), book("b")]
    lines = await run(search_args(*books), tokens=CHIRP_TOKENS)
    cursors = [line["cursor"] for line in lines if line["type"] == "checkpoint"]
    assert decode_b64_json(cursors[-1])["state"] == {"authDropped": 1, "paceMs": 0}

    route.reset()
    route.mock(side_effect=None, return_value=httpx.Response(200, json=fixture("chirp", "search_page_1")))
    keys = [b["key"] for b in books]
    cursor = encode_batch_cursor(OP, 1, args_fingerprint(keys), {"authDropped": 1})
    resumed = await run(search_args(*books), tokens=CHIRP_TOKENS, cursor=cursor)
    assert route.call_count == 1
    assert "authorization" not in route.calls[0].request.headers
    assert warnings(resumed) == []
    assert items(resumed)[0]["status"] == "priced"


@respx.mock
async def test_chirp_search_keeps_the_sign_in_state_in_every_checkpoint() -> None:
    respx.post(URL).respond(200, json=fixture("chirp", "search_page_1"))
    lines = await run(search_args(), tokens=CHIRP_TOKENS)
    [cursor] = [line["cursor"] for line in lines if line["type"] == "checkpoint"]
    assert decode_b64_json(cursor)["state"] == {"authDropped": 0, "paceMs": 0}


@respx.mock
async def test_chirp_search_anonymous_auth_error_is_skip_unavailable() -> None:
    respx.post(URL).respond(200, json={"errors": [{"code": "unauthorized"}]})
    lines = await run(search_args())
    assert items(lines)[0]["status"] == "skip"
    assert items(lines)[0]["reason"] == "unavailable"
    assert warnings(lines) == []


@respx.mock
async def test_chirp_search_matches_normalized_display_title() -> None:
    respx.post(URL).respond(200, json=response_with(audiobook(title="X: A Novel", authors=("Ann Author",))))
    [outcome] = items(await run(search_args(book("k", "X", "Ann Author"))))
    assert outcome["status"] == "priced"


@respx.mock
async def test_chirp_search_null_current_product_skipped() -> None:
    unpriceable = audiobook(product={})
    assert unpriceable["currentProduct"] is None
    respx.post(URL).respond(200, json=response_with(unpriceable))
    [outcome] = items(await run(search_args()))
    assert (outcome["status"], outcome["reason"]) == ("unknown", "no_match")

    second = audiobook(product={"discountPrice": "$5.00", "listingPrice": "$10.00"})
    respx.post(URL).respond(200, json=response_with(unpriceable, second))
    [outcome] = items(await run(search_args()))
    assert (outcome["status"], outcome["currentPrice"], outcome["listPrice"]) == ("priced", 500, 1000)


@respx.mock
@pytest.mark.parametrize(
    "product",
    [
        {"discountPrice": "Free", "isFreeListing": False},
        {"discountPrice": "", "isFreeListing": False},
        {"discountPrice": None, "isFreeListing": False},
        {"listingPrice": "$", "isFreeListing": False},
        {"discountPrice": "€5,00", "listingPrice": "£10.00"},  # two currencies for one product
    ],
)
async def test_unparseable_price_is_skip_no_offer(product: dict[str, Any]) -> None:
    respx.post(URL).respond(200, json=response_with(audiobook(product=product)))
    lines = await run(search_args())
    [outcome] = items(lines)
    assert (outcome["status"], outcome["reason"]) == ("skip", "no_offer")
    assert (outcome["currentPrice"], outcome["listPrice"], outcome["currency"]) == (None, None, None)
    assert_valid(lines, PriceOutcome)


@respx.mock
async def test_chirp_search_unparseable_first_match_falls_to_a_priceable_one() -> None:
    bad = audiobook(product={"discountPrice": "Free", "isFreeListing": False})
    good = audiobook(product={"discountPrice": "$3.00", "listingPrice": "$9.00"})
    respx.post(URL).respond(200, json=response_with(bad, good))
    [outcome] = items(await run(search_args()))
    assert (outcome["status"], outcome["currentPrice"]) == ("priced", 300)


@respx.mock
@pytest.mark.parametrize(("listing", "list_price"), [("$9.99", 999), (None, None), ("Free", None)])
async def test_chirp_search_free_listing_is_zero(listing: str | None, list_price: int | None) -> None:
    product = {"isFreeListing": True, "discountPrice": "Free", "listingPrice": listing}
    respx.post(URL).respond(200, json=response_with(audiobook(product=product)))
    lines = await run(search_args())
    [outcome] = items(lines)
    assert (outcome["status"], outcome["currentPrice"], outcome["listPrice"]) == ("priced", 0, list_price)
    assert outcome["currency"] == "USD"
    assert_valid(lines, PriceOutcome)


@respx.mock
async def test_chirp_search_currency_from_symbol() -> None:
    product = {"discountPrice": "£4.99", "listingPrice": "£9.99"}
    respx.post(URL).respond(200, json=response_with(audiobook(product=product)))
    [outcome] = items(await run(search_args()))
    assert (outcome["currency"], outcome["currentPrice"], outcome["listPrice"]) == ("GBP", 499, 999)


@respx.mock
async def test_chirp_search_unknown_not_found() -> None:
    respx.post(URL).respond(200, json=response_with())
    [outcome] = items(await run(search_args()))
    assert (outcome["status"], outcome["reason"]) == ("unknown", "not_found")


@respx.mock
async def test_chirp_search_unknown_no_match() -> None:
    respx.post(URL).respond(200, json=fixture("chirp", "search_page_1"))
    lines = await run(search_args(book("k", "Sample DisplayTitle 1", "Somebody Else Entirely")))
    [outcome] = items(lines)
    assert (outcome["status"], outcome["reason"]) == ("unknown", "no_match")
    assert_valid(lines, PriceOutcome)


@respx.mock
@pytest.mark.parametrize("title", ["(Untitled)", ": A Novel", "   "])
async def test_empty_normalized_title_chirp_no_request(title: str) -> None:
    route = respx.post(URL).respond(200, json=fixture("chirp", "search_page_1"))
    lines = await run(search_args(book("k", title)))
    [outcome] = items(lines)
    assert (outcome["status"], outcome["reason"]) == ("unknown", "no_match")
    assert not route.called


@respx.mock
@pytest.mark.parametrize(
    "response",
    [
        httpx.Response(500, text="SENTINEL-BODY"),
        httpx.Response(200, text="<html>SENTINEL-BODY</html>"),
        httpx.Response(200, json=["SENTINEL-BODY"]),
        httpx.Response(200, json={"data": None, "errors": [{"code": "internal", "message": "SENTINEL-BODY"}]}),
        httpx.Response(200, json={"data": {"audiobooks": {"objects": "SENTINEL-BODY"}}}),
        httpx.ConnectError("SENTINEL-BODY"),
    ],
)
async def test_chirp_search_non_200_is_skip_unavailable(response: httpx.Response | Exception) -> None:
    respx.post(URL).mock(side_effect=[response])
    lines = await run(search_args())
    [outcome] = items(lines)
    assert (outcome["status"], outcome["reason"]) == ("skip", "unavailable")
    assert lines[-1] == {"type": "done"}
    assert "SENTINEL-BODY" not in json.dumps(lines)


@respx.mock
async def test_chirp_search_resumes_from_cursor() -> None:
    books = [book("a", "Sample DisplayTitle 1"), book("b", "Title B"), book("c", "Title C")]
    keys = [b["key"] for b in books]
    route = respx.post(URL).respond(200, json=fixture("chirp", "search_page_1"))
    cursor = encode_batch_cursor(OP, 1, args_fingerprint(keys), {})
    lines = await run(search_args(*books), cursor=cursor)
    assert sorted(o["key"] for o in items(lines)) == ["b", "c"]
    assert sorted(body["variables"]["query"] for body in sent(route)) == ["Title B", "Title C"]
    assert lines[-1] == {"type": "done"}

    other = encode_batch_cursor(OP, 1, args_fingerprint(["x", "y", "z"]), {})
    lines = await run(search_args(*books), cursor=other)
    assert lines == [{"type": "error", "code": "bad_request", "message": "invalid cursor", "retryable": False}]


@respx.mock
async def test_chirp_search_malformed_tokens_are_bad_request() -> None:
    route = respx.post(URL).respond(200, json=fixture("chirp", "search_page_1"))
    lines = await run(search_args(), tokens={"nope": "SENTINEL-TOKEN"})
    assert lines == [{"type": "error", "code": "bad_request", "message": "invalid tokens", "retryable": False}]
    assert not route.called


def test_chirp_search_registration() -> None:
    spec = lookup(OP, 1)
    assert spec.provider == "chirp"
    assert spec.hosts("us") == frozenset({"api.chirpbooks.com"})


@respx.mock
async def test_chirp_logs_nothing_secret(caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.DEBUG)
    secret = "SECRET-CHIRP-TOKEN-QX9"
    tokens = {"token": secret}

    def search(request: httpx.Request) -> httpx.Response:
        if "authorization" in request.headers:
            return httpx.Response(200, json={"errors": [{"code": "token_invalid", "message": "SENTINEL-BODY"}]})
        return httpx.Response(500, text="SENTINEL-BODY")

    respx.post(URL).mock(side_effect=search)
    out = await run(search_args(), tokens=tokens)
    respx.post(URL).respond(500, text="SENTINEL-BODY")
    out += await run_lines("chirp.wishlist", "chirp", tokens, args={})
    respx.post(URL).respond(200, json={"errors": [{"code": "token_invalid", "message": "SENTINEL-BODY"}]})
    out += await run_lines("chirp.wishlist", "chirp", tokens, args={})
    respx.post(URL).respond(200, json=fixture("chirp", "wishlist_page_2"))
    out += await run_lines("chirp.wishlist", "chirp", tokens, args={})
    text = json.dumps(out) + caplog.text
    assert secret not in text
    assert "SENTINEL-BODY" not in text
    assert "Sample DisplayTitle" not in caplog.text


# --- translated editions --------------------------------------------------------------------------------------------


@respx.mock
async def test_chirp_search_skips_a_translated_edition_listed_first() -> None:
    spanish = audiobook("Sample DisplayTitle 1 (Spanish Edition)", product={"discountPrice": "$1.99"})
    respx.post(URL).respond(200, json=response_with(spanish, audiobook()))
    (item,) = items(await run(search_args()))
    assert (item["status"], item["currentPrice"]) == ("priced", 2499)


@respx.mock
async def test_chirp_search_only_translated_editions_is_no_match() -> None:
    respx.post(URL).respond(200, json=response_with(audiobook("Sample DisplayTitle 1 (Edizione Italiana)")))
    (item,) = items(await run(search_args()))
    assert (item["status"], item["reason"]) == ("unknown", "no_match")


@respx.mock
async def test_chirp_search_unmarked_edition_ranks_before_one_marked_english() -> None:
    marked = audiobook("Sample DisplayTitle 1 (English Edition)", product={"discountPrice": "$5.99"})
    respx.post(URL).respond(200, json=response_with(marked, audiobook()))
    (item,) = items(await run(search_args()))
    assert item["currentPrice"] == 2499
