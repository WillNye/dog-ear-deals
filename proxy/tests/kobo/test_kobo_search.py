"""`kobo.search`, replaying the recorded search pages (odd pages are `book` searches, even pages `audiobook`), and the
Kobo session's one shared token refresh."""

import asyncio
import copy
import logging
from decimal import Decimal
from typing import Any

import httpx
import pytest
import respx
from conftest import GOOD_SESSION, app_client, ndjson, op_body
from op_helpers import KOBO_TOKENS, FakeTime, checkpoints, decode_b64_json, fixture, items, run_lines, types

from dogear_proxy.contracts import PriceOutcome
from dogear_proxy.ops.registry import lookup
from dogear_proxy.retailers.kobo import KOBO_LOCALE_PATH, member_price, store_url

SEARCH_URL = "https://storeapi.kobo.com/v1/products"
REFRESH_URL = "https://storeapi.kobo.com/v1/auth/refresh"
REFRESHED = {"TokenType": "Bearer", "AccessToken": "FAKE-KOBO-NEW", "RefreshToken": "FAKE-KOBO-ROTATED"}
EBOOK_PAGE = fixture("kobo", "search_page_1")
AUDIOBOOK_PAGE = fixture("kobo", "search_page_2")
COVER = "https://cdn.kobo.com/book-images/{}/image.jpg"


def book(key: str = "k1", title: str = "Sample Title 1", authors: str = "Sample Contributors 1") -> dict[str, str]:
    return {"key": key, "title": title, "authors": authors}


async def search(
    books: list[dict[str, str]], book_format: str = "ebook", *, locale: str = "us", cursor: str | None = None
) -> list[dict[str, Any]]:
    return await run_lines(
        "kobo.search", "kobo", KOBO_TOKENS, args={"format": book_format, "books": books}, cursor=cursor, locale=locale
    )


def product(key: str = "Book", **fields: Any) -> dict[str, Any]:
    """The first recorded e-book result with `fields` changed (a field set to None is removed)."""
    base = copy.deepcopy(EBOOK_PAGE["Items"][0]["Book"])
    for name, value in fields.items():
        if value is None:
            base.pop(name, None)
        else:
            base[name] = value
    return {key: base}


def page_of(*entries: dict[str, Any]) -> dict[str, Any]:
    return {**EBOOK_PAGE, "Items": list(entries)}


def outcome(lines: list[dict[str, Any]]) -> dict[str, Any]:
    """The one outcome, validated, without its unset (null) fields."""
    found = items(lines)
    assert len(found) == 1
    PriceOutcome.model_validate(found[0])
    return {name: value for name, value in found[0].items() if value is not None}


# --- priced from the recordings -------------------------------------------------------------------------------------


@respx.mock
async def test_kobo_search_ebook_priced_from_fixture() -> None:
    route = respx.get(SEARCH_URL).respond(200, json=EBOOK_PAGE)
    lines = await search([book(title="Sample Title 1: A Novel")])
    first = EBOOK_PAGE["Items"][0]["Book"]
    assert outcome(lines) == {
        "key": "k1",
        "retailer": "kobo_ebook",
        "format": "ebook",
        "status": "priced",
        "currency": "USD",
        "listPrice": 999,
        "currentPrice": 999,
        "productUrl": "https://www.kobo.com/us/en/ebook/Sample Slug 1",
        "imageUrl": COVER.format(first["ImageId"]),
    }
    request = route.calls[0].request
    assert dict(request.url.params) == {
        "q": "Sample Title 1",
        "typesToInclude": "book",
        "pageindex": "0",
        "pagesize": "20",
    }
    assert request.headers["accept"] == "application/json"
    assert request.headers["authorization"] == "Bearer FAKE-KOBO-ACCESS"
    assert request.headers["user-agent"].endswith("(Kobo Touch 0373/4.38.23171)")
    assert types(lines)[-1] == "done"


@respx.mock
async def test_kobo_search_audiobook_priced_from_fixture() -> None:
    route = respx.get(SEARCH_URL).respond(200, json=AUDIOBOOK_PAGE)
    lines = await search([book(authors="Sample Contributors 2")], "audiobook")
    first = AUDIOBOOK_PAGE["Items"][0]["Audiobook"]
    assert outcome(lines) == {
        "key": "k1",
        "retailer": "kobo_audiobook",
        "format": "audiobook",
        "status": "priced",
        "currency": "USD",
        "listPrice": 4499,
        "currentPrice": 4499,
        "altPrice": 4049,  # the recorded LovePrice
        "productUrl": "https://www.kobo.com/us/en/audiobook/Sample Slug 2",
        "imageUrl": COVER.format(first["ImageId"]),
    }
    assert route.calls[0].request.url.params["typesToInclude"] == "audiobook"


@respx.mock
async def test_kobo_search_ignores_the_other_formats_metadata() -> None:
    respx.get(SEARCH_URL).respond(200, json=AUDIOBOOK_PAGE)  # only `Audiobook` entries: none for an e-book search
    lines = await search([book(authors="Sample Contributors 2")], "ebook")
    assert outcome(lines) == {"key": "k1", "retailer": "kobo_ebook", "format": "ebook", "status": "unknown",
                              "reason": "no_match"}  # fmt: skip


@respx.mock
async def test_kobo_search_no_product_url_for_uk() -> None:
    respx.get(SEARCH_URL).respond(200, json=EBOOK_PAGE)
    found = outcome(await search([book()], locale="uk"))
    assert found["status"] == "priced"
    assert "productUrl" not in found
    assert found["currency"] == "USD"  # the price's own currency field wins over the region's


@respx.mock
async def test_kobo_search_currency_falls_back_to_region() -> None:
    respx.get(SEARCH_URL).respond(200, json=page_of(product(Price={"Price": 12.5})))
    found = outcome(await search([book()], locale="de"))
    assert (found["currency"], found["currentPrice"]) == ("EUR", 1250)
    assert found["productUrl"] == "https://www.kobo.com/de/de/ebook/Sample Slug 1"


# --- price rules ----------------------------------------------------------------------------------------------------


@respx.mock
async def test_kobo_search_is_free_is_zero() -> None:
    respx.get(SEARCH_URL).respond(200, json=page_of(product(IsFree=True, Price={"Currency": "USD", "Price": 4.99})))
    found = outcome(await search([book()]))
    assert (found["currentPrice"], found["listPrice"]) == (0, 499)


@respx.mock
async def test_kobo_search_was_price_is_list() -> None:
    respx.get(SEARCH_URL).respond(200, json=page_of(product(WasPrice=14.99)))
    found = outcome(await search([book()]))
    assert (found["currentPrice"], found["listPrice"]) == (999, 1499)


@respx.mock
async def test_kobo_search_member_price_subscription_zero() -> None:
    respx.get(SEARCH_URL).respond(
        200, json=page_of(product(ApplicableSubscriptions=["sub-1"], LovePrice={"Currency": "USD", "Price": 8.99}))
    )
    found = outcome(await search([book()]))
    assert (found["currentPrice"], found["altPrice"]) == (999, 0)


@respx.mock
async def test_kobo_search_love_price_only_when_lower() -> None:
    respx.get(SEARCH_URL).mock(
        side_effect=[
            httpx.Response(200, json=page_of(product(LovePrice={"Currency": "USD", "Price": 12.99}))),
            httpx.Response(200, json=page_of(product(ActiveLovePrice=7.99, LovePrice={"Price": 8.99}))),
        ]
    )
    first = outcome(await search([book()]))
    assert "altPrice" not in first
    second = outcome(await search([book()]))
    assert second["altPrice"] == 799  # ActiveLovePrice wins over LovePrice


def test_member_price_rules() -> None:
    current = Decimal("9.99")
    assert member_price({}, current) is None
    assert member_price({"ApplicableSubscriptions": []}, current) is None
    assert member_price({"ApplicableSubscriptions": ["x"]}, current) == 0
    assert member_price({"LovePrice": {"Price": 8.99}}, current) == Decimal("8.99")
    assert member_price({"LovePrice": 9.99}, current) is None  # not lower
    assert member_price({"LovePrice": "abc"}, current) is None
    assert member_price({"LovePrice": True}, current) is None
    assert member_price({"LovePrice": -1}, current) is None
    assert member_price({"LovePrice": {"Price": None}}, current) is None


@respx.mock
async def test_kobo_search_item_without_price_passes_to_next() -> None:
    no_price = product(Price={"Currency": "USD"})
    no_title = product(Title=None)
    other = product(Title="Something Else")
    priced = product(Price={"Currency": "USD", "Price": 3.99})
    respx.get(SEARCH_URL).respond(200, json=page_of(no_price, no_title, other, {"Book": None}, "junk", priced))
    assert outcome(await search([book()]))["currentPrice"] == 399


@respx.mock
async def test_kobo_search_unparseable_price_is_skip_no_offer() -> None:
    respx.get(SEARCH_URL).respond(200, json=page_of(product(Price={"Currency": "USD", "Price": "n/a"})))
    assert outcome(await search([book()])) == {"key": "k1", "retailer": "kobo_ebook", "format": "ebook",
                                               "status": "skip", "reason": "no_offer"}  # fmt: skip


@respx.mock
async def test_kobo_search_unknown_not_found() -> None:
    respx.get(SEARCH_URL).mock(
        side_effect=[httpx.Response(200, json={**EBOOK_PAGE, "Items": []}), httpx.Response(200, json={"Items": None})]
    )
    for _ in range(2):
        assert outcome(await search([book()])) == {"key": "k1", "retailer": "kobo_ebook", "format": "ebook",
                                                   "status": "unknown", "reason": "not_found"}  # fmt: skip


@respx.mock
async def test_kobo_search_unknown_no_match() -> None:
    respx.get(SEARCH_URL).respond(200, json=EBOOK_PAGE)
    lines = await search([book(title="Not A Recorded Title"), book("k2", authors="Zzz Qqq")])
    assert sorted((o["key"], o["status"], o["reason"]) for o in items(lines)) == [
        ("k1", "unknown", "no_match"),
        ("k2", "unknown", "no_match"),
    ]


@respx.mock
async def test_empty_normalized_title_kobo_no_request() -> None:
    route = respx.get(SEARCH_URL).respond(200, json=EBOOK_PAGE)
    lines = await search([book(title="(Untitled)"), book("k2", title=": A Novel")])
    assert route.call_count == 0
    assert sorted((o["key"], o["status"], o["reason"]) for o in items(lines)) == [
        ("k1", "unknown", "no_match"),
        ("k2", "unknown", "no_match"),
    ]


# --- failures -------------------------------------------------------------------------------------------------------


@respx.mock
async def test_concurrent_401s_refresh_once_tokens_first() -> None:
    refresh = respx.post(REFRESH_URL).respond(200, json=REFRESHED)
    seen: list[str] = []
    all_sent = asyncio.Event()

    async def side_effect(request: httpx.Request) -> httpx.Response:
        seen.append(request.headers["authorization"])
        if request.headers["authorization"] == "Bearer FAKE-KOBO-ACCESS":
            if seen.count("Bearer FAKE-KOBO-ACCESS") == 5:
                all_sent.set()
            await asyncio.wait_for(all_sent.wait(), 5)  # every first request is in flight before any 401 lands
            return httpx.Response(401)
        return httpx.Response(200, json=EBOOK_PAGE)

    respx.get(SEARCH_URL).mock(side_effect=side_effect)
    lines = await search([book(f"k{n}") for n in range(5)])
    assert refresh.call_count == 1
    assert types(lines).count("tokens") == 1
    assert types(lines)[0] == "tokens"  # before every item and progress line: the client stores it at once
    tokens_line = lines[types(lines).index("tokens")]
    assert tokens_line["provider"] == "kobo"
    assert tokens_line["tokens"]["accessToken"] == "FAKE-KOBO-NEW"
    assert tokens_line["tokens"]["refreshToken"] == "FAKE-KOBO-ROTATED"
    assert tokens_line["tokens"]["deviceId"] == KOBO_TOKENS["deviceId"]
    assert seen.count("Bearer FAKE-KOBO-ACCESS") == 5
    assert seen.count("Bearer FAKE-KOBO-NEW") == 5
    assert sorted(o["key"] for o in items(lines) if o["status"] == "priced") == [f"k{n}" for n in range(5)]
    assert lines[-1] == {"type": "done"}


@respx.mock
async def test_kobo_search_401_after_refresh_is_auth_expired_not_unknown() -> None:
    refresh = respx.post(REFRESH_URL).respond(200, json=REFRESHED)
    respx.get(SEARCH_URL).respond(401)
    lines = await search([book(f"k{n}") for n in range(3)])
    assert refresh.call_count == 1
    assert items(lines) == []
    assert types(lines)[0] == "tokens"
    assert lines[-1] == {"type": "error", "code": "auth_expired", "message": "Kobo session expired", "retryable": False}


@respx.mock
async def test_kobo_search_failed_refresh_is_auth_expired() -> None:
    respx.post(REFRESH_URL).respond(401)
    respx.get(SEARCH_URL).respond(401)
    lines = await search([book()])
    assert items(lines) == []
    assert lines[-1]["code"] == "auth_expired"


@respx.mock
@pytest.mark.parametrize(
    "response",
    [
        httpx.Response(503),
        httpx.Response(500),
        httpx.Response(404),
        httpx.Response(200, text="<html>"),
        httpx.Response(200, json=["not", "an", "object"]),
    ],
)
async def test_kobo_search_5xx_is_skip_unavailable(response: httpx.Response) -> None:
    respx.get(SEARCH_URL).mock(return_value=response)
    lines = await search([book()])
    assert outcome(lines) == {"key": "k1", "retailer": "kobo_ebook", "format": "ebook", "status": "skip",
                              "reason": "unavailable"}  # fmt: skip
    assert lines[-1] == {"type": "done"}


@respx.mock
async def test_kobo_search_transport_error_is_skip_unavailable() -> None:
    respx.get(SEARCH_URL).mock(side_effect=httpx.ConnectError("boom"))
    assert outcome(await search([book()]))["reason"] == "unavailable"


# --- batching -------------------------------------------------------------------------------------------------------


@respx.mock
async def test_kobo_search_resumes_from_cursor() -> None:
    route = respx.get(SEARCH_URL).respond(200, json=EBOOK_PAGE)
    books = [book(f"k{n}") for n in range(3)]
    first = await search(books)
    assert len(items(first)) == 3
    cursor = checkpoints(first)[0]
    assert decode_b64_json(cursor)["index"] == 1
    route.reset()
    lines = await search(books, cursor=cursor)
    assert sorted(o["key"] for o in items(lines)) == ["k1", "k2"]
    assert route.call_count == 2


@respx.mock
async def test_kobo_search_cursor_bound_to_format() -> None:
    respx.get(SEARCH_URL).respond(200, json=EBOOK_PAGE)
    books = [book(f"k{n}") for n in range(2)]
    cursor = checkpoints(await search(books))[0]
    lines = await search(books, "audiobook", cursor=cursor)
    assert lines == [{"type": "error", "code": "bad_request", "message": "invalid cursor", "retryable": False}]


async def test_kobo_search_needs_tokens() -> None:
    lines = await run_lines("kobo.search", "kobo", None, args={"format": "ebook", "books": [book()]})
    assert lines == [{"type": "error", "code": "bad_request", "message": "tokens required", "retryable": False}]


def test_kobo_search_spec() -> None:
    spec = lookup("kobo.search", 1)
    assert spec.provider == "kobo"
    assert spec.hosts("us") == frozenset({"storeapi.kobo.com"})
    assert spec.hosts("jp") == frozenset({"storeapi.kobo.com"})


def test_store_url_locales() -> None:
    assert set(KOBO_LOCALE_PATH) == {"us", "ca", "au", "de", "fr", "it", "es", "in"}
    assert store_url("ca", "ebook", "dune-1") == "https://www.kobo.com/ca/en/ebook/dune-1"
    assert store_url("fr", "audiobook", "dune-1") == "https://www.kobo.com/fr/fr/audiobook/dune-1"
    assert store_url("in", "ebook", "dune-1") == "https://www.kobo.com/in/en/ebook/dune-1"
    for locale in ("uk", "jp", "br"):
        assert store_url(locale, "ebook", "dune-1") is None  # type: ignore[arg-type]
    assert store_url("us", "ebook", None) is None
    assert store_url("us", "ebook", "") is None


@respx.mock
async def test_kobo_search_logs_nothing_secret(caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.DEBUG)
    respx.post(REFRESH_URL).respond(200, json=REFRESHED)
    respx.get(SEARCH_URL).mock(
        side_effect=[httpx.Response(401), httpx.Response(200, json=EBOOK_PAGE), httpx.Response(503, text="SENTINEL")]
    )
    body = op_body(
        "kobo.search",
        args={"format": "ebook", "books": [book(), book("k2", title="Private Title Sentinel")]},
        tokens={"kobo": KOBO_TOKENS},
    )
    async with app_client() as client:
        resp = await client.post("/v1/op", json=body, headers={"x-dogear-session": GOOD_SESSION})
    lines = ndjson(resp)
    assert lines[-1] == {"type": "done"}
    for secret in ("FAKE-KOBO", "FAKE-USER", "Private Title Sentinel", "SENTINEL", "Sample Contributors"):
        assert secret not in caplog.text


# --- fix round 1 ----------------------------------------------------------------------------------------------------


class HeldRefresh:
    """A refresh POST that waits until released, so other requests can arrive while it is in flight."""

    def __init__(self) -> None:
        self.started = asyncio.Event()
        self.release = asyncio.Event()
        self.route = respx.post(REFRESH_URL).mock(side_effect=self._respond)

    async def _respond(self, request: httpx.Request) -> httpx.Response:
        self.started.set()
        await asyncio.wait_for(self.release.wait(), 5)
        return httpx.Response(200, json=REFRESHED)

    def release_soon(self) -> None:
        asyncio.get_running_loop().call_later(0.01, self.release.set)


@respx.mock
async def test_kobo_search_403_mid_refresh_waits_and_retries_with_new_token() -> None:
    held = HeldRefresh()
    old_calls = 0

    async def side_effect(request: httpx.Request) -> httpx.Response:
        nonlocal old_calls
        if request.headers["authorization"] == "Bearer FAKE-KOBO-NEW":
            return httpx.Response(200, json=EBOOK_PAGE)
        old_calls += 1
        if old_calls == 1:
            return httpx.Response(401)  # starts the refresh
        await asyncio.wait_for(held.started.wait(), 5)
        held.release_soon()  # the refresh finishes only after this 403 has arrived
        return httpx.Response(403)

    respx.get(SEARCH_URL).mock(side_effect=side_effect)
    lines = await search([book("k1"), book("k2")])
    assert held.route.call_count == 1
    assert types(lines)[0] == "tokens"
    assert sorted((o["key"], o["status"]) for o in items(lines)) == [("k1", "priced"), ("k2", "priced")]
    assert lines[-1] == {"type": "done"}


@respx.mock
async def test_kobo_search_batch_cancelled_mid_refresh_still_emits_tokens() -> None:
    """A sibling's failure cancels the batch while the refresh is in flight. Kobo has already rotated the refresh
    token by the time it answers, so the `tokens` line must still go out, before the terminal error."""
    held = HeldRefresh()
    old_calls = 0
    got_403 = asyncio.Event()

    async def side_effect(request: httpx.Request) -> httpx.Response:
        nonlocal old_calls
        if request.headers["authorization"] == "Bearer FAKE-KOBO-NEW":
            return httpx.Response(200, json=EBOOK_PAGE)
        old_calls += 1
        call = old_calls
        if call == 1:
            return httpx.Response(401)  # k1 starts the refresh
        await asyncio.wait_for(held.started.wait(), 5)
        if call == 2:
            got_403.set()
            return httpx.Response(403)  # k2: a 403 mid-refresh
        await asyncio.wait_for(got_403.wait(), 5)
        held.release_soon()
        raise RuntimeError("k3 fails: the TaskGroup cancels k1 and k2 mid-refresh")

    respx.get(SEARCH_URL).mock(side_effect=side_effect)
    lines = await search([book("k1"), book("k2"), book("k3")])
    assert held.route.call_count == 1
    assert types(lines) == ["tokens", "error"]
    assert lines[0]["tokens"]["refreshToken"] == "FAKE-KOBO-ROTATED"
    assert lines[-1] == {"type": "error", "code": "upstream_error", "message": "internal error", "retryable": True}


@respx.mock
async def test_kobo_search_failed_refresh_is_attempted_once() -> None:
    refresh = respx.post(REFRESH_URL).respond(503)
    respx.get(SEARCH_URL).respond(401)
    lines = await search([book(f"k{n}") for n in range(4)])
    assert refresh.call_count == 1
    assert lines[-1]["type"] == "error"


@respx.mock
@pytest.mark.parametrize("amount", [1e30, "1e999", 10**40])
async def test_kobo_search_absurd_price_skips_only_that_book(amount: Any) -> None:
    absurd = page_of(product(Price={"Currency": "USD", "Price": amount}))

    def side_effect(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json=absurd if request.url.params["q"] == "Sample Title 1" else EBOOK_PAGE)

    respx.get(SEARCH_URL).mock(side_effect=side_effect)
    lines = await search([book("k1"), book("k2", title="Sample Title 2")])
    outcomes = {o["key"]: (o["status"], o["reason"]) for o in items(lines)}
    assert outcomes == {"k1": ("skip", "no_offer"), "k2": ("priced", None)}
    assert lines[-1] == {"type": "done"}


# --- translated editions --------------------------------------------------------------------------------------------


def foreign_first(page: int, foreign: int, english: int) -> dict[str, Any]:
    """Recorded audiobook page `page` with its foreign-language entry moved first and given the English entry's
    contributors (a translation keeps the original author), so it matches the query as well as the English one."""
    recorded = copy.deepcopy(fixture("kobo", f"search_page_{page}"))
    entries = recorded["Items"]
    entries[foreign]["Audiobook"]["Contributors"] = entries[english]["Audiobook"]["Contributors"]
    recorded["Items"] = [entries[foreign], *[e for i, e in enumerate(entries) if i != foreign]]
    return recorded


@pytest.mark.parametrize(
    ("page", "foreign", "english", "price"),
    [(2, 1, 0, 4499), (4, 1, 0, 2120), (6, 2, 0, 1099)],  # recorded nl, pt and it editions
)
@respx.mock
async def test_kobo_search_skips_a_translated_edition_listed_first(
    page: int, foreign: int, english: int, price: int
) -> None:
    recorded = foreign_first(page, foreign, english)
    assert recorded["Items"][0]["Audiobook"]["Language"] not in ("en", None)
    respx.get(SEARCH_URL).respond(200, json=recorded)
    authors = recorded["Items"][0]["Audiobook"]["Contributors"]
    title = recorded["Items"][0]["Audiobook"]["Title"]
    found = outcome(await search([book(title=title, authors=authors)], "audiobook"))
    assert (found["status"], found["currentPrice"]) == ("priced", price)


@respx.mock
async def test_kobo_search_only_translated_editions_is_no_match() -> None:
    recorded = foreign_first(2, 1, 0)
    recorded["Items"] = recorded["Items"][:1]  # the Dutch edition alone
    respx.get(SEARCH_URL).respond(200, json=recorded)
    entry = recorded["Items"][0]["Audiobook"]
    lines = await search([book(title=entry["Title"], authors=entry["Contributors"])], "audiobook")
    assert outcome(lines) == {"key": "k1", "retailer": "kobo_audiobook", "format": "audiobook",
                              "status": "unknown", "reason": "no_match"}  # fmt: skip


@respx.mock
async def test_kobo_search_marker_in_title_excludes_too() -> None:
    marked = product(Title="Sample Title 1 (Edizione Italiana)", Price={"Currency": "USD", "Price": 1.99})
    respx.get(SEARCH_URL).respond(200, json=page_of(marked, product()))
    assert outcome(await search([book()]))["currentPrice"] == 999


@respx.mock
async def test_kobo_search_store_language_ranks_before_english() -> None:
    english = product(Language="en", Price={"Currency": "EUR", "Price": 3.99})
    german = product(Language="de", Price={"Currency": "EUR", "Price": 7.99})
    italian = product(Language="it", Price={"Currency": "EUR", "Price": 0.99})
    respx.get(SEARCH_URL).respond(200, json=page_of(italian, english, german))
    assert outcome(await search([book()], locale="de"))["currentPrice"] == 799
    respx.get(SEARCH_URL).respond(200, json=page_of(italian, english))
    assert outcome(await search([book()], locale="de"))["currentPrice"] == 399  # English when no German edition


@respx.mock
async def test_kobo_search_result_without_language_field_is_kept() -> None:
    respx.get(SEARCH_URL).respond(200, json=page_of(product(Language=None)))
    assert outcome(await search([book()]))["status"] == "priced"


@respx.mock
async def test_kobo_search_starts_no_refresh_once_the_op_should_yield() -> None:
    """Kobo rotates the refresh token: a refresh started this late could be cut off by the invocation's end after Kobo
    rotated it, and the client would have to pair the device again. The book is left for the continuation call."""
    time = FakeTime()
    refresh = respx.post(REFRESH_URL).respond(200, json=REFRESHED)

    def late_401(request: httpx.Request) -> httpx.Response:
        time.now = 290.0  # 10 s of the 300 s budget left: under the 15 s margin
        return httpx.Response(401)

    respx.get(SEARCH_URL).mock(side_effect=late_401)
    lines = await run_lines("kobo.search", "kobo", KOBO_TOKENS, args={"format": "ebook", "books": [book()]}, time=time)
    assert refresh.call_count == 0
    assert items(lines) == []
    assert "tokens" not in types(lines)
    assert lines[-1] == {"type": "done", "state": {"more": True}}


@respx.mock
async def test_kobo_library_starts_no_refresh_once_the_op_should_yield() -> None:
    time = FakeTime()
    refresh = respx.post(REFRESH_URL).respond(200, json=REFRESHED)

    def late_401(request: httpx.Request) -> httpx.Response:
        time.now = 290.0
        return httpx.Response(401)

    respx.get("https://storeapi.kobo.com/v1/library/sync").mock(side_effect=late_401)
    lines = await run_lines("kobo.library", "kobo", KOBO_TOKENS, args={}, time=time)
    assert refresh.call_count == 0
    assert lines[-1] == {"type": "done", "state": {"more": True}}
