"""`librofm.price`: the details request per ISBN, up to 10 immediate attempts, the price in minor units."""

import logging
from typing import Any

import httpx
import pytest
import respx
from op_helpers import LIBRO_TOKENS, FakeTime, assert_valid, checkpoints, decode_b64_json, fixture, items, run_lines

from dogear_proxy.contracts import PriceOutcome
from dogear_proxy.ops.registry import lookup

OP = "librofm.price"
DETAILS = "https://libro.fm/api/v11/explore/audiobook_details"
ISBN = "9780000000001"


def logged(caplog: pytest.LogCaptureFixture) -> str:
    """Every log record that would reach production logs: `logs.configure_logging` sets httpx and httpcore to
    WARNING, so only their records below WARNING (the request lines, with URLs) are left out."""
    return "\n".join(
        r.getMessage()
        for r in caplog.records
        if r.levelno >= logging.WARNING or not r.name.startswith(("httpx", "httpcore"))
    )


def url(isbn: str = ISBN) -> str:
    return f"{DETAILS}/{isbn}"


def details(price: object = "14.99", **purchase: object) -> dict[str, Any]:
    body = fixture("librofm", "price_page_1")
    body["data"]["purchase_info"]["price"] = price
    body["data"]["purchase_info"].update(purchase)
    return body


async def run(*isbns: str, cursor: str | None = None, locale: str = "us") -> list[dict[str, Any]]:
    args = {"isbns": list(isbns or [ISBN])}
    return await run_lines(OP, "librofm", LIBRO_TOKENS, args=args, cursor=cursor, locale=locale)


def skip(reason: str, key: str = ISBN) -> dict[str, Any]:
    return {
        "key": key,
        "retailer": "librofm",
        "format": "audiobook",
        "status": "skip",
        "reason": reason,
        "currency": None,
        "listPrice": None,
        "currentPrice": None,
        "altPrice": None,
        "plusCatalog": None,
        "productUrl": None,
        "imageUrl": None,
    }


@respx.mock
async def test_librofm_price_priced_from_fixture() -> None:
    body = fixture("librofm", "price_page_1")
    assert body["data"]["purchase_info"]["price"] == "33.07"
    route = respx.get(url()).respond(200, json=body)
    lines = await run()
    assert items(lines) == [
        {
            "key": ISBN,
            "retailer": "librofm",
            "format": "audiobook",
            "status": "priced",
            "reason": None,
            "currency": "USD",
            "listPrice": None,
            "currentPrice": 3307,
            "altPrice": None,
            "plusCatalog": None,
            "productUrl": f"https://libro.fm/audiobooks/{ISBN}",
            "imageUrl": "https://example.invalid/cover.jpg",
        }
    ]
    assert_valid(lines, PriceOutcome)
    assert lines[-1] == {"type": "done"}
    assert route.call_count == 1
    request = route.calls.last.request
    assert request.method == "GET"
    assert request.url.query == b""
    assert request.headers["authorization"] == "Bearer FAKE-LIBRO-TOKEN"
    assert request.headers["x-librofm-osver"] == "Android 11"


@respx.mock
async def test_librofm_price_every_fixture_prices() -> None:
    isbns = [f"978000000000{n}" for n in (1, 2, 3)]
    for n, isbn in enumerate(isbns, start=1):
        respx.get(url(isbn)).respond(200, json=fixture("librofm", f"price_page_{n}"))
    lines = await run(*isbns)
    prices = {i["key"]: i["currentPrice"] for i in items(lines)}
    assert prices == {isbns[0]: 3307, isbns[1]: 1266, isbns[2]: 1068}


@respx.mock
@pytest.mark.parametrize(
    ("purchase", "locale", "currency", "minor"),
    [
        ({"price": "€12,99", "currency": "GBP"}, "us", "GBP", 1299),  # an API field wins
        ({"price": "€12,99"}, "us", "EUR", 1299),  # then the code the price text names
        ({"price": "$22.50"}, "au", "AUD", 2250),  # a bare $ names nothing: the region's currency
        ({"price": "9.99"}, "uk", "GBP", 999),  # the region's currency in another Libro.fm region
        ({"price": "￥1500"}, "us", "JPY", 1500),  # JPY has no minor unit (only Libro.fm regions are priced)
    ],
)
async def test_currency_from_field_then_symbol_then_region(
    purchase: dict[str, Any], locale: str, currency: str, minor: int
) -> None:
    respx.get(url()).respond(200, json=details(**purchase))
    outcome = items(await run(locale=locale))[0]
    assert (outcome["status"], outcome["currency"], outcome["currentPrice"]) == ("priced", currency, minor)


@respx.mock
async def test_librofm_price_ignores_a_currency_field_that_is_not_iso() -> None:
    respx.get(url()).respond(200, json=details(price="9.99", currency="dollars"))
    outcome = items(await run())[0]
    assert (outcome["currency"], outcome["currentPrice"]) == ("USD", 999)


@respx.mock
@pytest.mark.parametrize(
    "response",
    [
        httpx.Response(500),
        httpx.Response(503, text="SENTINEL-BODY"),
        httpx.Response(200, text=""),
        httpx.Response(200, json={}),
        httpx.Response(200, json=None),
        httpx.Response(200, text="<html>"),
    ],
)
async def test_librofm_price_retries_up_to_10_then_skip(response: httpx.Response) -> None:
    route = respx.get(url()).mock(return_value=response)
    lines = await run()
    assert route.call_count == 10
    assert items(lines) == [skip("unavailable")]
    assert lines[-1] == {"type": "done"}


@respx.mock
async def test_librofm_price_404_is_unknown_not_found_without_retry() -> None:
    route = respx.get(url()).respond(404, text="SENTINEL-BODY")
    lines = await run()
    assert route.call_count == 1
    assert items(lines) == [{**skip("not_found"), "status": "unknown"}]
    assert lines[-1] == {"type": "done"}


@respx.mock
async def test_librofm_price_429_backs_off_then_prices() -> None:
    time = FakeTime()
    route = respx.get(url()).mock(
        side_effect=[httpx.Response(429), httpx.Response(429), httpx.Response(200, json=details("4.00"))]
    )
    lines = await run_lines(OP, "librofm", LIBRO_TOKENS, args={"isbns": [ISBN]}, time=time)
    assert route.call_count == 3
    assert time.sleeps == [2.0, 4.0]
    outcome = items(lines)[0]
    assert (outcome["status"], outcome["currentPrice"]) == ("priced", 400)
    assert [line for line in lines if line["type"] == "warning"] == []


@respx.mock
@pytest.mark.parametrize(("retry_after", "slept"), [("6", 6.0), ("100", 8.0), ("soon", 2.0)])
async def test_librofm_price_429_honors_retry_after_up_to_8s(retry_after: str, slept: float) -> None:
    time = FakeTime()
    respx.get(url()).mock(
        side_effect=[httpx.Response(429, headers={"retry-after": retry_after}), httpx.Response(200, json=details())]
    )
    await run_lines(OP, "librofm", LIBRO_TOKENS, args={"isbns": [ISBN]}, time=time)
    assert time.sleeps == [slept]


@respx.mock
async def test_librofm_price_429_gives_up_as_throttled_and_skips_the_rest() -> None:
    time = FakeTime()
    isbns = [f"97800000000{n:02d}" for n in range(11)]  # one more than the concurrency
    route = respx.get(url__startswith=DETAILS).respond(429)
    lines = await run_lines(OP, "librofm", LIBRO_TOKENS, args={"isbns": isbns}, time=time)
    # Each unit that sends anything tries 4 times (waiting 2, 4, 8 s); once one has given up, units that have not
    # sent a request yet skip without one, so the 11th (beyond the concurrency) never does.
    tried = route.call_count // 4
    assert route.call_count == 4 * tried
    assert 1 <= tried <= 10
    assert sorted(time.sleeps) == sorted([2.0, 4.0, 8.0] * tried)
    assert {(i["status"], i["reason"]) for i in items(lines)} == {("skip", "throttled")}
    assert len(items(lines)) == 11
    assert [line for line in lines if line["type"] == "warning"] == [
        {"type": "warning", "code": "throttled", "message": "Libro.fm is throttling requests"}
    ]
    assert lines[-1] == {"type": "done", "retryAfterMs": 8000}


@respx.mock
async def test_librofm_price_429_does_not_wait_past_the_budget() -> None:
    time = FakeTime()

    def throttled_near_deadline(request: httpx.Request) -> httpx.Response:
        time.now = 290.0  # 10 s of the 300 s budget left: under the 15 s margin
        return httpx.Response(429)

    route = respx.get(url()).mock(side_effect=throttled_near_deadline)
    lines = await run_lines(OP, "librofm", LIBRO_TOKENS, args={"isbns": [ISBN]}, time=time)
    assert route.call_count == 1
    assert time.sleeps == []
    assert items(lines) == [skip("throttled")]
    assert lines[-1] == {"type": "done", "retryAfterMs": 8000}


@respx.mock
async def test_librofm_price_not_for_sale_is_unavailable() -> None:
    route = respx.get(url()).respond(200, json=details("0.00", for_sale=False))
    lines = await run()
    assert route.call_count == 1
    assert items(lines) == [skip("unavailable")]
    body = details(for_sale=False)
    del body["data"]["purchase_info"]["price"]
    respx.get(url()).respond(200, json=body)
    assert items(await run()) == [skip("unavailable")]


@respx.mock
async def test_librofm_price_network_errors_retry_then_skip() -> None:
    route = respx.get(url()).mock(side_effect=httpx.ConnectError("boom"))
    lines = await run()
    assert route.call_count == 10
    assert items(lines) == [skip("unavailable")]


@respx.mock
async def test_librofm_price_stops_retrying_when_budget_runs_low() -> None:
    time = FakeTime()

    def slow_failure(request: httpx.Request) -> httpx.Response:
        time.now += 100.0  # three slow attempts leave less than the 15 s margin of the 300 s budget
        return httpx.Response(503)

    route = respx.get(url()).mock(side_effect=slow_failure)
    lines = await run_lines(OP, "librofm", LIBRO_TOKENS, args={"isbns": [ISBN]}, time=time)
    assert route.call_count == 3
    assert items(lines) == [skip("unavailable")]
    assert lines[-1] == {"type": "done"}


@respx.mock
async def test_librofm_price_unit_cut_short_by_the_budget_is_redone_next_call() -> None:
    """Only the call's first ISBN reports a budget-cut retry as final (so every call makes progress); a later one is
    left unfinished, and the continuation, where it is first, retries it with a fresh budget."""
    time = FakeTime()
    first, second = "9780000000001", "9780000000002"
    respx.get(url(first)).respond(200, json=details("2.00"))

    def slow_failure(request: httpx.Request) -> httpx.Response:
        time.now += 100.0
        return httpx.Response(503)

    slow = respx.get(url(second)).mock(side_effect=slow_failure)
    lines = await run_lines(OP, "librofm", LIBRO_TOKENS, args={"isbns": [first, second]}, time=time)
    assert [(i["key"], i["status"]) for i in items(lines)] == [(first, "priced")]
    assert slow.call_count == 3
    assert [decode_b64_json(c)["index"] for c in checkpoints(lines)] == [1]
    assert lines[-1] == {"type": "done", "state": {"more": True}}

    slow.mock(side_effect=None, return_value=httpx.Response(200, json=details("3.00")))
    resumed = await run(first, second, cursor=checkpoints(lines)[-1])
    assert [(i["key"], i["status"]) for i in items(resumed)] == [(second, "priced")]
    assert resumed[-1] == {"type": "done"}


@respx.mock
@pytest.mark.parametrize("locale", ["jp", "fr", "de", "in", "br"])
async def test_librofm_price_outside_its_regions_is_bad_request(locale: str) -> None:
    """Libro.fm sells in us, ca, uk and au; elsewhere a bare "33.07" would be read in the wrong currency."""
    route = respx.route().respond(200, json=details())
    lines = await run(locale=locale)
    assert route.call_count == 0
    assert lines == [{"type": "error", "code": "bad_request", "message": "unsupported locale", "retryable": False}]


@respx.mock
async def test_librofm_price_empty_then_success() -> None:
    route = respx.get(url()).mock(
        side_effect=[httpx.Response(200, json={}), httpx.Response(502), httpx.Response(200, json=details("5.00"))]
    )
    outcome = items(await run())[0]
    assert route.call_count == 3
    assert (outcome["status"], outcome["currentPrice"]) == ("priced", 500)


@respx.mock
@pytest.mark.parametrize("status", [401, 403])
async def test_librofm_price_401_is_auth_expired(status: int) -> None:
    route = respx.get(url()).respond(status)
    lines = await run()
    assert route.call_count == 1
    assert items(lines) == []
    assert lines[-1] == {
        "type": "error",
        "code": "auth_expired",
        "message": "Libro.fm session expired",
        "retryable": False,
    }


@respx.mock
@pytest.mark.parametrize("isbn", ["../../x", "9781234567897.0", "978123456789?", "97812345678#7", "978-1234567897"])
async def test_path_traversal_isbn_rejected_without_request(isbn: str) -> None:
    route = respx.route().respond(200, json=details())
    lines = await run(isbn)
    assert route.call_count == 0
    assert lines == [{"type": "error", "code": "bad_request", "message": "invalid args", "retryable": False}]


@respx.mock
@pytest.mark.parametrize("price", ["Free", "", "$", None, True, {"amount": 1}])
async def test_librofm_price_unparseable_price_is_skip_no_offer(price: object) -> None:
    route = respx.get(url()).respond(200, json=details(price))
    lines = await run()
    assert route.call_count == 1  # a response was read: no retry
    assert items(lines) == [skip("no_offer")]


@respx.mock
@pytest.mark.parametrize("body", [{"data": {}}, {"data": {"audiobook": {}}}, {"data": None}, {"other": 1}])
async def test_librofm_price_missing_purchase_info_is_skip_no_offer(body: dict[str, Any]) -> None:
    respx.get(url()).respond(200, json=body)
    assert items(await run()) == [skip("no_offer")]


@respx.mock
async def test_librofm_price_numeric_price_and_missing_cover() -> None:
    body = details(12.5)
    del body["data"]["audiobook"]["cover_url"]
    respx.get(url()).respond(200, json=body)
    outcome = items(await run())[0]
    assert (outcome["currentPrice"], outcome["imageUrl"]) == (1250, None)


@respx.mock
async def test_librofm_price_isbn10_is_requested_as_isbn13() -> None:
    """Libro.fm catalogs ISBN-13s: an ISBN-10 (even one ending in `X`) is priced through its 978 form, and the
    outcome keeps the requested key."""
    route = respx.get(url("9781234567897")).respond(200, json=details("1.00"))
    outcome = items(await run("123456789X"))[0]
    assert route.call_count == 1
    assert (outcome["key"], outcome["status"], outcome["currentPrice"]) == ("123456789X", "priced", 100)
    assert outcome["productUrl"] == "https://libro.fm/audiobooks/9781234567897"


@respx.mock
async def test_librofm_price_resumes_from_cursor() -> None:
    isbns = [f"978000000000{n}" for n in (1, 2, 3)]
    routes = {isbn: respx.get(url(isbn)).respond(200, json=details("2.00")) for isbn in isbns}
    lines = await run(*isbns)
    assert sorted(i["key"] for i in items(lines)) == isbns
    first = checkpoints(lines)[0]
    assert decode_b64_json(first)["index"] == 1

    resumed = await run(*isbns, cursor=first)
    assert sorted(i["key"] for i in items(resumed)) == isbns[1:]
    assert [routes[isbn].call_count for isbn in isbns] == [1, 2, 2]
    assert resumed[-1] == {"type": "done"}

    other = await run(isbns[0], cursor=first)  # a cursor for another ISBN list is rejected
    assert other[-1] == {"type": "error", "code": "bad_request", "message": "invalid cursor", "retryable": False}


@respx.mock
async def test_librofm_price_logs_nothing_secret(caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.DEBUG)
    respx.get(url()).respond(500, text="SENTINEL-BODY")
    lines = await run()
    respx.get(url()).respond(401, text="SENTINEL-BODY")
    lines += await run()
    respx.get(url()).respond(200, json=details("SENTINEL-PRICE"))
    lines += await run()
    assert '"code": "auth_expired"' in logged(caplog)  # the one op log line is there, and carries no values
    for secret in ("FAKE-LIBRO-TOKEN", "SENTINEL-BODY", "SENTINEL-PRICE", ISBN):
        assert secret not in logged(caplog)
    for secret in ("FAKE-LIBRO-TOKEN", "SENTINEL-BODY", "SENTINEL-PRICE"):
        assert secret not in str(lines)


def test_librofm_price_registration() -> None:
    spec = lookup(OP, 1)
    assert spec.provider == "librofm"
    assert spec.hosts("us") == frozenset({"libro.fm"})
    assert spec.args.__name__ == "LibroPriceArgs"
