"""`audible.library {since?}`: an incremental read by purchase date, only once `purchased_after` is verified live, and
the next read's marker (`done.state.newestPurchaseMs`)."""

from typing import Any

import httpx
import pytest
import respx
from op_helpers import AMAZON_TOKENS, checkpoints, fixture, items, run_lines

from dogear_proxy.ops import audible_ops

LIBRARY_URL = "https://api.audible.com/1.0/library"
OP = "audible.library"
# The recorder's synthetic purchase dates in the committed fixture: 2000-01-01T00:00:0{0,1,2}.000Z.
FIXTURE_NEWEST_MS = 946684802000  # 2000-01-01T00:00:02.000Z
# Test-only purchase dates set over the fixture's, and the newest as epoch ms.
PURCHASES = ["2026-01-02T03:04:05.678Z", "2026-03-01T00:00:00.000Z", "2025-12-31T23:59:59Z"]
NEWEST_MS = 1772323200000  # 2026-03-01T00:00:00.000Z


def library_body(purchases: list[str | None] | None = None) -> dict[str, Any]:
    body = fixture("audible", "library_page_1")
    for raw, date in zip(body["items"], PURCHASES if purchases is None else purchases, strict=True):
        raw["purchase_date"] = date
    return body


def library_route(purchases: list[str | None] | None = None) -> respx.Route:
    return respx.get(LIBRARY_URL).respond(200, json=library_body(purchases), headers={"total-count": "3"})


@respx.mock
async def test_audible_library_since_sends_purchased_after(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(audible_ops, "AUDIBLE_SINCE_VERIFIED", True)
    route = library_route()
    lines = await run_lines(OP, "amazon", AMAZON_TOKENS, args={"since": 1764547200000})
    request = route.calls.last.request
    assert request.url.params["purchased_after"] == "2025-11-30T00:00:00.000Z"  # since − 24 h overlap
    assert request.url.params["page"] == "1"
    assert len(items(lines)) == 3
    assert lines[-1] == {"type": "done", "state": {"incremental": True, "newestPurchaseMs": NEWEST_MS}}


@respx.mock
async def test_audible_library_since_keeps_milliseconds(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(audible_ops, "AUDIBLE_SINCE_VERIFIED", True)
    route = library_route()
    await run_lines(OP, "amazon", AMAZON_TOKENS, args={"since": 1764547200123})
    assert route.call_count == 1
    assert route.calls.last.request.url.params["purchased_after"] == "2025-11-30T00:00:00.123Z"


@respx.mock
async def test_audible_library_since_overlaps_by_a_day(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(audible_ops, "AUDIBLE_SINCE_VERIFIED", True)
    route = library_route()
    since = 1764547200000
    await run_lines(OP, "amazon", AMAZON_TOKENS, args={"since": since})
    assert audible_ops.AUDIBLE_SINCE_OVERLAP_MS == 24 * 60 * 60 * 1000
    expected = audible_ops.purchased_after(since - audible_ops.AUDIBLE_SINCE_OVERLAP_MS)
    assert route.calls.last.request.url.params["purchased_after"] == expected


@respx.mock
async def test_audible_library_overlap_stops_at_the_epoch(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(audible_ops, "AUDIBLE_SINCE_VERIFIED", True)
    route = library_route()
    await run_lines(OP, "amazon", AMAZON_TOKENS, args={"since": 1000})
    assert route.calls.last.request.url.params["purchased_after"] == "1970-01-01T00:00:00.000Z"


@respx.mock
async def test_audible_library_overlap_items_do_not_move_the_marker_back(monkeypatch: pytest.MonkeyPatch) -> None:
    """Books in the overlap window are older than `since`: they are replayed, and the marker stays at `since`."""
    monkeypatch.setattr(audible_ops, "AUDIBLE_SINCE_VERIFIED", True)
    library_route()
    since = NEWEST_MS + 60_000  # every returned purchase is in the overlap, before `since`
    lines = await run_lines(OP, "amazon", AMAZON_TOKENS, args={"since": since})
    assert len(items(lines)) == 3
    assert lines[-1] == {"type": "done", "state": {"incremental": True, "newestPurchaseMs": since}}


@respx.mock
async def test_audible_library_marker_from_fixture_dates() -> None:
    respx.get(LIBRARY_URL).respond(200, json=fixture("audible", "library_page_1"), headers={"total-count": "3"})
    lines = await run_lines(OP, "amazon", AMAZON_TOKENS, args={})
    assert lines[-1] == {"type": "done", "state": {"incremental": False, "newestPurchaseMs": FIXTURE_NEWEST_MS}}


@respx.mock
async def test_audible_library_since_ignored_when_unverified(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(audible_ops, "AUDIBLE_SINCE_VERIFIED", False)
    route = library_route()
    lines = await run_lines(OP, "amazon", AMAZON_TOKENS, args={"since": 1764547200000})
    assert "purchased_after" not in route.calls.last.request.url.params
    assert len(items(lines)) == 3
    assert lines[-1] == {"type": "done", "state": {"incremental": False, "newestPurchaseMs": NEWEST_MS}}


@respx.mock
@pytest.mark.parametrize("verified", [True, False])
async def test_audible_library_without_since_is_a_full_read(monkeypatch: pytest.MonkeyPatch, verified: bool) -> None:
    monkeypatch.setattr(audible_ops, "AUDIBLE_SINCE_VERIFIED", verified)
    route = library_route()
    lines = await run_lines(OP, "amazon", AMAZON_TOKENS, args={})
    assert "purchased_after" not in route.calls.last.request.url.params
    assert lines[-1] == {"type": "done", "state": {"incremental": False, "newestPurchaseMs": NEWEST_MS}}


@respx.mock
async def test_audible_library_marker_ignores_missing_and_bad_dates() -> None:
    library_route([None, "not a date", "2025-12-31T23:59:59Z"])
    lines = await run_lines(OP, "amazon", AMAZON_TOKENS, args={})
    assert lines[-1]["state"]["newestPurchaseMs"] == 1767225599000


@respx.mock
async def test_audible_library_no_new_purchases_keeps_since(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(audible_ops, "AUDIBLE_SINCE_VERIFIED", True)
    respx.get(LIBRARY_URL).respond(200, json={"items": []}, headers={"total-count": "0"})
    lines = await run_lines(OP, "amazon", AMAZON_TOKENS, args={"since": 1764547200000})
    assert items(lines) == []
    assert lines[-1] == {"type": "done", "state": {"incremental": True, "newestPurchaseMs": 1764547200000}}


@respx.mock
async def test_audible_library_empty_full_read_has_no_marker() -> None:
    respx.get(LIBRARY_URL).respond(200, json={"items": []}, headers={"total-count": "0"})
    lines = await run_lines(OP, "amazon", AMAZON_TOKENS, args={})
    assert lines[-1] == {"type": "done", "state": {"incremental": False}}


@respx.mock
async def test_audible_library_marker_is_newest_over_pages() -> None:
    first = library_body(["2026-01-01T00:00:00Z", "2026-01-02T00:00:00Z", "2026-01-03T00:00:00Z"])
    first["items"] = first["items"] * 334  # 1002 items > one page of 1000: the header says there is a page 2
    second = library_body(["2026-03-01T00:00:00.000Z", "2025-01-01T00:00:00Z", None])
    respx.get(LIBRARY_URL).mock(
        side_effect=[
            httpx.Response(200, json={"items": first["items"][:1000]}, headers={"total-count": "1003"}),
            httpx.Response(200, json=second, headers={"total-count": "1003"}),
        ]
    )
    lines = await run_lines(OP, "amazon", AMAZON_TOKENS, args={})
    assert len(checkpoints(lines)) == 1
    assert lines[-1] == {"type": "done", "state": {"incremental": False, "newestPurchaseMs": NEWEST_MS}}


@pytest.mark.parametrize("since", [-1, "yesterday", 1.5])
async def test_audible_library_bad_since_is_bad_request(since: object) -> None:
    lines = await run_lines(OP, "amazon", AMAZON_TOKENS, args={"since": since})
    assert lines == [{"type": "error", "code": "bad_request", "message": "invalid args", "retryable": False}]


@respx.mock
async def test_audible_library_since_past_any_date_is_bad_request(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(audible_ops, "AUDIBLE_SINCE_VERIFIED", True)
    route = library_route()
    lines = await run_lines(OP, "amazon", AMAZON_TOKENS, args={"since": 10**20})
    assert lines == [{"type": "error", "code": "bad_request", "message": "invalid args", "retryable": False}]
    assert route.call_count == 0
