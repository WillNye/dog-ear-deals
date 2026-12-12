"""`kindle.price`: batched offers with a single-ASIN fallback.

`tests/fixtures/kindle/price_page_*.json` are recorded offers responses (Kindle UA, 2026-12-12; queries Dune and
Frankenstein): `resources[]` with `asin` and `personalizedActionOutput.personalizedActions[]`, a `Buy` action whose
`offer` has `digitalPrice` and `fullPrice` `{value, currency}`, a `Borrow` action with `actionProgram.programCode`
`KINDLE_UNLIMITED` and no price, and priceless `Sample` and `Gift` actions. Edge cases build bodies in that shape."""

import json
import logging
from typing import Any

import httpx
import pytest
import respx
from op_helpers import (
    AMAZON_TOKENS,
    FakeTime,
    assert_valid,
    checkpoints,
    decode_b64_json,
    fixture,
    items,
    run_lines,
    types,
)
from op_helpers import warnings as warning_lines

from dogear_proxy.contracts import PriceOutcome
from dogear_proxy.ops.batch import args_fingerprint, encode_batch_cursor
from dogear_proxy.ops.registry import lookup
from dogear_proxy.retailers.amazon.kindle import KINDLE_UA, OFFERS_BATCH_SIZE, OFFERS_HEADERS, offers_url

OP = "kindle.price"
OFFERS_PREFIX = "https://www.amazon.com/api/bifrost/offers/batch/v1/"
TOKEN_URL = "https://api.amazon.com/auth/token"
THROTTLED_MESSAGE = "Amazon is throttling Kindle requests; skipping the remaining Kindle lookups."


def asin(n: int) -> str:
    return f"B0TEST{n:04d}"


def buy(value: Any, full: Any = None, currency: str | None = "USD") -> dict[str, Any]:
    digital: dict[str, Any] = {"value": value, "displayablePrice": "Sample Text"}
    if currency is not None:
        digital["currency"] = currency
    offer: dict[str, Any] = {"digitalPrice": digital, "printListPrice": {"value": 0.0, "currency": "USD"}}
    if full is not None:
        offer["fullPrice"] = {"value": full, "currency": currency or "USD"}
    return {"actionType": "Buy", "offer": offer}


KU_BORROW = {"actionType": "Borrow", "actionProgram": {"programCode": "KINDLE_UNLIMITED"}, "offer": {}}
SAMPLE = {"actionType": "Sample", "offer": {}}
GIFT = {"actionType": "Gift", "offer": {}}


def resource(asin_: str, *actions: dict[str, Any]) -> dict[str, Any]:
    return {
        "asin": asin_,
        "glProductGroupType": "ebook_display_on_website",
        "personalizedActionOutput": {"availability": "regular_order", "personalizedActions": list(actions)},
    }


def offers(*resources: dict[str, Any]) -> dict[str, Any]:
    return {"httpStatusCode": 200, "status": "SUCCESS", "resources": list(resources)}


def requested_asins(request: httpx.Request) -> list[str]:
    return request.url.path.removeprefix("/api/bifrost/offers/batch/v1/").split(",")


def mock_offers(by_asin: dict[str, dict[str, Any]]) -> respx.Route:
    """Answer each offers request with the resources for its ASINs (in reverse order, as Amazon doesn't keep it)."""

    def side_effect(request: httpx.Request) -> httpx.Response:
        found = [by_asin[a] for a in requested_asins(request) if a in by_asin]
        return httpx.Response(200, json=offers(*reversed(found)))

    return respx.get(url__startswith=OFFERS_PREFIX).mock(side_effect=side_effect)


async def run(asins: list[str], **kwargs: Any) -> list[dict[str, Any]]:
    tokens = kwargs.pop("tokens", AMAZON_TOKENS)
    return await run_lines(OP, "amazon", tokens, args={"asins": asins}, **kwargs)


def outcome(lines: list[dict[str, Any]], key: str) -> dict[str, Any]:
    return next(item for item in items(lines) if item["key"] == key)


def recorded(page: int, index: int) -> dict[str, Any]:
    resource_: dict[str, Any] = fixture("kindle", f"price_page_{page}")["resources"][index]
    return resource_


@respx.mock
async def test_kindle_price_priced_from_fixture() -> None:
    offer = recorded(1, 2)  # Buy $9.99 (full $10.99), Sample, Gift
    mock_offers({offer["asin"]: offer})
    lines = await run([offer["asin"]])
    assert items(lines) == [
        {
            "key": offer["asin"],
            "retailer": "kindle",
            "format": "ebook",
            "status": "priced",
            "reason": None,
            "currency": "USD",  # the recorded digitalPrice.currency
            "listPrice": 1099,
            "currentPrice": 999,
            "altPrice": None,
            "plusCatalog": None,
            "productUrl": f"https://www.amazon.com/dp/{offer['asin']}",
            "imageUrl": None,
        }
    ]
    assert_valid(lines, PriceOutcome)
    assert types(lines)[-1] == "done"


@respx.mock
async def test_kindle_price_every_recorded_offer_prices() -> None:
    """Each recorded resource, batch or single, prices; the recorded Kindle Unlimited borrow sets `altPrice` 0."""
    by_asin = {r["asin"]: r for page in range(1, 5) for r in fixture("kindle", f"price_page_{page}")["resources"]}
    mock_offers(by_asin)
    lines = await run(sorted(by_asin))
    outcomes = {o["key"]: o for o in items(lines)}
    assert {o["status"] for o in outcomes.values()} == {"priced"}
    assert all(o["currency"] == "USD" and o["listPrice"] >= o["currentPrice"] > 0 for o in outcomes.values())
    borrowable = recorded(3, 0)
    assert outcomes[borrowable["asin"]]["altPrice"] == 0
    assert (outcomes[borrowable["asin"]]["currentPrice"], outcomes[borrowable["asin"]]["listPrice"]) == (99, 895)
    assert types(lines)[-1] == "done"


@respx.mock
async def test_kindle_price_request_shape() -> None:
    route = mock_offers({asin(1): resource(asin(1), buy(9.99)), asin(2): resource(asin(2), buy(1.99))})
    await run([asin(1), asin(2)])
    assert route.call_count == 1
    request = route.calls.last.request
    assert str(request.url) == offers_url("com", [asin(1), asin(2)])
    assert request.url.params["ref_"] == "KindleDeepLinkOffers"
    assert request.headers["x-client-id"] == OFFERS_HEADERS["x-client-id"]
    assert request.headers["cookie"] == "session-id=FAKE-SESSION-ID; x-access-token=Atna|FAKE-OLD"
    assert request.headers["user-agent"] == KINDLE_UA
    assert request.headers["x-adp-token"] == "FAKE-ADP-TOKEN"
    assert request.headers["x-adp-signature"].endswith("Z")


def test_kindle_price_hosts() -> None:
    hosts = lookup(OP, 1).hosts
    assert hosts("us") == frozenset({"www.amazon.com", "api.amazon.com"})
    assert hosts("uk") == frozenset({"www.amazon.co.uk", "api.amazon.co.uk"})
    assert hosts("br") == frozenset()


@respx.mock
async def test_kindle_price_currency_falls_back_to_the_region() -> None:
    respx.get(url__startswith="https://www.amazon.co.uk/api/bifrost/offers/batch/v1/").respond(
        200, json=offers(resource(asin(1), buy(4.99, currency=None)))
    )
    lines = await run([asin(1)], tokens={**AMAZON_TOKENS, "locale": "uk"}, locale="uk")
    priced = items(lines)[0]
    assert (priced["currency"], priced["currentPrice"]) == ("GBP", 499)
    assert priced["productUrl"] == f"https://www.amazon.co.uk/dp/{asin(1)}"


@respx.mock
async def test_kindle_price_jpy_has_no_decimals() -> None:
    respx.get(url__startswith="https://www.amazon.co.jp/api/bifrost/offers/batch/v1/").respond(
        200, json=offers(resource(asin(1), buy(550, 1100, currency="JPY")))
    )
    lines = await run([asin(1)], tokens={**AMAZON_TOKENS, "locale": "jp"}, locale="jp")
    assert (items(lines)[0]["currentPrice"], items(lines)[0]["listPrice"]) == (550, 1100)


@respx.mock
async def test_kindle_price_ku_sets_alt_zero() -> None:
    mock_offers({asin(1): resource(asin(1), KU_BORROW, buy(0.99, 8.95), SAMPLE, GIFT)})
    lines = await run([asin(1)])
    priced = items(lines)[0]
    assert (priced["status"], priced["currentPrice"], priced["listPrice"], priced["altPrice"]) == (
        "priced",
        99,
        895,
        0,
    )
    assert_valid(lines, PriceOutcome)


@respx.mock
async def test_kindle_price_ku_only_is_unknown_not_for_sale() -> None:
    mock_offers({asin(1): resource(asin(1), KU_BORROW, SAMPLE)})
    lines = await run([asin(1)])
    assert (items(lines)[0]["status"], items(lines)[0]["reason"]) == ("unknown", "not_for_sale")
    assert items(lines)[0]["altPrice"] is None
    assert_valid(lines, PriceOutcome)


@respx.mock
async def test_kindle_price_no_actions_is_skip_no_offer() -> None:
    route = mock_offers({asin(1): resource(asin(1))})
    time = FakeTime()
    lines = await run([asin(1)], time=time)
    assert (items(lines)[0]["status"], items(lines)[0]["reason"]) == ("skip", "no_offer")
    assert route.call_count == 1  # returned without actions: no single-ASIN fallback (only a missing ASIN has one)
    assert time.sleeps.count(1.0) == 0
    assert_valid(lines, PriceOutcome)


@respx.mock
async def test_kindle_price_single_fallback_gives_up_after_10_tries() -> None:
    def side_effect(request: httpx.Request) -> httpx.Response:
        if requested_asins(request) == [asin(1), asin(2)]:
            return httpx.Response(200, json=offers(resource(asin(2), buy(1.99))))  # asin 1 missing
        return httpx.Response(200, json=offers(resource(asin(1))))  # never any actions

    route = respx.get(url__startswith=OFFERS_PREFIX).mock(side_effect=side_effect)
    time = FakeTime()
    lines = await run([asin(1), asin(2)], time=time)
    assert (outcome(lines, asin(1))["status"], outcome(lines, asin(1))["reason"]) == ("skip", "no_offer")
    assert route.call_count == 1 + 10
    assert time.sleeps.count(1.0) == 9


@respx.mock
async def test_kindle_price_priceless_actions_are_skip_no_offer() -> None:
    mock_offers({asin(1): resource(asin(1), SAMPLE, GIFT)})
    lines = await run([asin(1)])
    assert (items(lines)[0]["status"], items(lines)[0]["reason"]) == ("skip", "no_offer")


@respx.mock
@pytest.mark.parametrize("value", [None, "Free", "", -1.0, True, {"amount": 1}])
async def test_kindle_price_unparseable_price_is_never_zero(value: Any) -> None:
    mock_offers({asin(1): resource(asin(1), buy(value, 10.99))})
    lines = await run([asin(1)])
    assert (items(lines)[0]["status"], items(lines)[0]["reason"]) == ("skip", "no_offer")
    assert_valid(lines, PriceOutcome)


@respx.mock
@pytest.mark.parametrize(
    "actions",
    [
        [buy("Free", 9.99), buy(4.99, 9.99)],
        [buy(4.99, 9.99), buy(None)],
        [KU_BORROW, buy(4.99, 9.99), buy(-1.0)],
    ],
)
async def test_kindle_price_unparseable_action_skips_only_that_action(actions: list[dict[str, Any]]) -> None:
    mock_offers({asin(1): resource(asin(1), *actions)})
    lines = await run([asin(1)])
    priced = items(lines)[0]
    assert (priced["status"], priced["currentPrice"], priced["listPrice"]) == ("priced", 499, 999)


@respx.mock
async def test_kindle_price_borrow_with_unpriced_buy_is_no_offer() -> None:
    mock_offers({asin(1): resource(asin(1), KU_BORROW, buy("n/a"))})
    lines = await run([asin(1)])
    assert (items(lines)[0]["status"], items(lines)[0]["reason"]) == ("skip", "no_offer")


@respx.mock
async def test_kindle_price_free_is_zero() -> None:
    mock_offers({asin(1): resource(asin(1), buy(0.0, 4.99))})
    lines = await run([asin(1)])
    assert (items(lines)[0]["currentPrice"], items(lines)[0]["listPrice"]) == (0, 499)


@respx.mock
async def test_kindle_price_later_buy_action_wins() -> None:
    mock_offers({asin(1): resource(asin(1), buy(5.99, 7.99), buy(3.99, 6.99))})
    lines = await run([asin(1)])
    assert (items(lines)[0]["currentPrice"], items(lines)[0]["listPrice"]) == (399, 699)


@respx.mock
@pytest.mark.parametrize(
    ("current", "full", "expected_list"),
    [(9.99, 4.99, 999), (9.99, None, 999), (9.99, 0, 999), (9.99, "n/a", 999), (2.99, 9.99, 999)],
)
async def test_kindle_price_list_price_never_below_current(current: float, full: Any, expected_list: int) -> None:
    mock_offers({asin(1): resource(asin(1), buy(current, full))})
    lines = await run([asin(1)])
    assert items(lines)[0]["listPrice"] == expected_list
    assert items(lines)[0]["listPrice"] >= items(lines)[0]["currentPrice"]


@respx.mock
async def test_kindle_price_batches_of_100() -> None:
    asins = [asin(n) for n in range(250)]
    route = mock_offers({a: resource(a, buy(1.99)) for a in asins})
    lines = await run(asins)
    assert OFFERS_BATCH_SIZE == 100
    assert [requested_asins(call.request) for call in route.calls] == [asins[:100], asins[100:200], asins[200:]]
    assert [item["status"] for item in items(lines)] == ["priced"] * 250
    assert [item["key"] for item in items(lines)] == asins  # args order
    assert types(lines)[-1] == "done"


@respx.mock
async def test_kindle_price_batch_resource_for_another_asin_is_ignored() -> None:
    def side_effect(request: httpx.Request) -> httpx.Response:
        if requested_asins(request) == [asin(1), asin(2)]:
            return httpx.Response(200, json=offers(resource(asin(2), buy(1.99)), resource(asin(9), buy(0.01))))
        return httpx.Response(200, json=offers(resource(asin(1), buy(2.99))))

    respx.get(url__startswith=OFFERS_PREFIX).mock(side_effect=side_effect)
    lines = await run([asin(1), asin(2)])
    assert outcome(lines, asin(1))["currentPrice"] == 299  # from the single-ASIN fallback
    assert outcome(lines, asin(2))["currentPrice"] == 199


@respx.mock
async def test_kindle_price_single_fallback_retries() -> None:
    singles = iter([offers(resource(asin(1))), offers(resource(asin(1), buy(4.99, 9.99)))])

    def side_effect(request: httpx.Request) -> httpx.Response:
        if requested_asins(request) == [asin(1), asin(2)]:
            return httpx.Response(200, json=offers(resource(asin(2), buy(1.99))))  # asin 1 missing
        return httpx.Response(200, json=next(singles))

    route = respx.get(url__startswith=OFFERS_PREFIX).mock(side_effect=side_effect)
    time = FakeTime()
    lines = await run([asin(1), asin(2)], time=time)
    assert (outcome(lines, asin(1))["status"], outcome(lines, asin(1))["currentPrice"]) == ("priced", 499)
    assert route.call_count == 3
    assert [requested_asins(call.request) for call in route.calls[1:]] == [[asin(1)], [asin(1)]]
    assert time.sleeps.count(1.0) == 1


@respx.mock
async def test_kindle_price_single_fallback_failure_is_skip_unavailable() -> None:
    def side_effect(request: httpx.Request) -> httpx.Response:
        if requested_asins(request) == [asin(1), asin(2)]:
            return httpx.Response(200, json=offers(resource(asin(2), buy(1.99))))
        return httpx.Response(500, text="SENTINEL")

    respx.get(url__startswith=OFFERS_PREFIX).mock(side_effect=side_effect)
    lines = await run([asin(1), asin(2)])
    assert (outcome(lines, asin(1))["status"], outcome(lines, asin(1))["reason"]) == ("skip", "unavailable")
    assert outcome(lines, asin(2))["status"] == "priced"
    assert "SENTINEL" not in json.dumps(lines)


@respx.mock
async def test_kindle_price_failed_batch_falls_back_per_asin() -> None:
    def side_effect(request: httpx.Request) -> httpx.Response:
        asins = requested_asins(request)
        if len(asins) > 1:
            return httpx.Response(500)
        return httpx.Response(200, json=offers(resource(asins[0], buy(1.99))))

    route = respx.get(url__startswith=OFFERS_PREFIX).mock(side_effect=side_effect)
    lines = await run([asin(1), asin(2)])
    assert [item["status"] for item in items(lines)] == ["priced", "priced"]
    assert route.call_count == 3  # the batch once (not once per ASIN), then one single request each


@pytest.mark.parametrize("bad", ["B0TEST000/", "../../x/y", "B0TEST0001,B0TEST0002", "b0test0001", "B0TEST00?1"])
async def test_bad_asin_rejected_before_any_request(bad: str) -> None:
    with respx.mock(assert_all_called=False) as mock:
        lines = await run([asin(1), bad])
        assert mock.calls.call_count == 0
    assert lines == [{"type": "error", "code": "bad_request", "message": "invalid args", "retryable": False}]


@respx.mock
async def test_kindle_price_throttle_gives_up_once() -> None:
    route = respx.get(url__startswith=OFFERS_PREFIX).respond(503, text="automated access SENTINEL")
    asins = [asin(n) for n in range(5)]
    lines = await run(asins)
    assert [(i["status"], i["reason"]) for i in items(lines)] == [("skip", "throttled")] * 5
    assert warning_lines(lines) == [{"type": "warning", "code": "throttled", "message": THROTTLED_MESSAGE}]
    assert route.call_count == 4  # the batch's 4 attempts; nothing after giving up
    assert lines[-1]["type"] == "done"
    assert lines[-1]["retryAfterMs"] > 0
    assert "SENTINEL" not in json.dumps(lines)
    assert_valid(lines, PriceOutcome)


@respx.mock
async def test_kindle_price_rejected_after_refresh_skips_rest() -> None:
    refresh = respx.post(TOKEN_URL).respond(200, json={"access_token": "Atna|FAKE-NEW", "expires_in": 3600})
    respx.get(url__startswith=OFFERS_PREFIX).respond(403)
    lines = await run([asin(1), asin(2)])
    assert refresh.call_count == 1
    assert [w["code"] for w in warning_lines(lines)] == ["kindle_rejected"]
    assert [(i["status"], i["reason"]) for i in items(lines)] == [("skip", "rejected")] * 2
    assert types(lines)[-1] == "done"


@respx.mock
async def test_kindle_price_resumes_from_cursor() -> None:
    asins = [asin(n) for n in range(250)]
    route = mock_offers({a: resource(a, buy(1.99)) for a in asins})
    cursor = encode_batch_cursor(OP, 100, args_fingerprint(asins), {"paceMs": 1000})
    time = FakeTime()
    lines = await run(asins, cursor=cursor, time=time)
    assert [requested_asins(call.request) for call in route.calls] == [asins[100:200], asins[200:]]
    assert [item["key"] for item in items(lines)] == asins[100:]
    assert time.sleeps[0] == 1.0  # the carried pace spaces the first two requests
    assert decode_b64_json(checkpoints(lines)[-1])["index"] == 250


@respx.mock
async def test_kindle_price_out_of_budget_ends_done_more() -> None:
    time = FakeTime()

    def side_effect(request: httpx.Request) -> httpx.Response:
        asins = requested_asins(request)
        if asins == [asin(1), asin(2)]:
            return httpx.Response(200, json=offers(resource(asin(1), buy(1.99))))  # asin 2 missing
        time.now = 299.8  # the single-ASIN retry for asin 2 would wait past the 300 s budget
        return httpx.Response(429)

    respx.get(url__startswith=OFFERS_PREFIX).mock(side_effect=side_effect)
    lines = await run([asin(1), asin(2)], time=time)
    assert [item["key"] for item in items(lines)] == [asin(1)]
    assert lines[-1]["type"] == "done"
    assert lines[-1]["state"] == {"more": True}
    assert decode_b64_json(checkpoints(lines)[-1])["index"] == 1


@respx.mock
async def test_kindle_price_logs_nothing_secret(caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.DEBUG)
    respx.post(TOKEN_URL).respond(200, json={"access_token": "Atna|FAKE-NEW", "expires_in": 3600})
    batch_responses = iter([httpx.Response(403), httpx.Response(500, text="SENTINEL body")])

    def side_effect(request: httpx.Request) -> httpx.Response:
        asins = requested_asins(request)
        if len(asins) > 1:
            return next(batch_responses)  # rejected, refreshed, then failed: each ASIN falls back
        return httpx.Response(200, json=offers(resource(asins[0], buy(1.99))))

    respx.get(url__startswith=OFFERS_PREFIX).mock(side_effect=side_effect)
    lines = await run([asin(1), asin(2)])
    assert [item["status"] for item in items(lines)] == ["priced", "priced"]
    text = caplog.text + json.dumps([line for line in lines if line["type"] != "tokens"])
    for secret in ("FAKE-ADP-TOKEN", "FAKE-OLD", "FAKE-NEW", "FAKE-REFRESH", "FAKE-SESSION-ID", "SENTINEL", "PRIVATE"):
        assert secret not in text
