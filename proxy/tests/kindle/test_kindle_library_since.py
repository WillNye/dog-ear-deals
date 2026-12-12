"""`kindle.library {since?}`: the library is read newest first, up to the newest ASIN already stored. `done.state`
reports whether `since` was reached (`incremental`) and the newest ASIN seen (`newestAsin`), the `since` of the next
incremental call."""

import base64
import json
from typing import Any

import httpx
import respx
from op_helpers import AMAZON_TOKENS, FakeTime, checkpoints, decode_b64_json, fixture, items, run_lines, types

OP = "kindle.library"
LIBRARY_URL = "https://read.amazon.com/kindle-library/search"


def library_page(n: int) -> Any:
    return fixture("kindle", f"library_page_{n}")


def asins(n: int) -> list[str]:
    return [item["asin"] for item in library_page(n)["itemsList"]]


def mock_library(time: FakeTime | None = None, yield_after_page_1: bool = False) -> list[str | None]:
    """Serve the two recorded pages; returns the paginationToken of each request."""
    requested: list[str | None] = []

    def side_effect(request: httpx.Request) -> httpx.Response:
        token = request.url.params.get("paginationToken")
        requested.append(token)
        if token is None and yield_after_page_1 and time is not None:
            time.now = 290.0  # under the 15 s yield margin once page 1 is back
        return httpx.Response(200, json=library_page(1) if token is None else library_page(2))

    respx.get(LIBRARY_URL).mock(side_effect=side_effect)
    return requested


async def run(args: dict[str, Any] | None = None, **kwargs: Any) -> list[dict[str, Any]]:
    return await run_lines(OP, "amazon", AMAZON_TOKENS, args=args or {}, **kwargs)


def encode(obj: dict[str, Any]) -> str:
    return base64.urlsafe_b64encode(json.dumps(obj).encode()).decode().rstrip("=")


@respx.mock
async def test_kindle_library_since_stops_at_known_asin() -> None:
    requested = mock_library()
    first, second, _ = asins(1)
    lines = await run({"since": second})
    assert [item["ebookAsin"] for item in items(lines)] == asins(1)  # the whole page that holds `since`
    assert requested == [None]  # no page-2 request
    assert lines[-1] == {"type": "done", "state": {"incremental": True, "newestAsin": first}}


@respx.mock
async def test_kindle_library_since_not_reached_is_full() -> None:
    requested = mock_library()
    lines = await run({"since": "B0ZZZZZZZZ"})
    assert [item["ebookAsin"] for item in items(lines)] == asins(1) + asins(2)
    assert requested == [None, "50"]
    assert lines[-1] == {"type": "done", "state": {"incremental": False, "newestAsin": asins(1)[0]}}


@respx.mock
async def test_kindle_library_since_on_a_later_page() -> None:
    requested = mock_library()
    lines = await run({"since": asins(2)[1]})
    assert [item["ebookAsin"] for item in items(lines)] == asins(1) + asins(2)
    assert requested == [None, "50"]
    assert lines[-1]["state"] == {"incremental": True, "newestAsin": asins(1)[0]}


@respx.mock
async def test_kindle_library_since_newest_is_unchanged_library() -> None:
    requested = mock_library()
    lines = await run({"since": asins(1)[0]})
    assert [item["ebookAsin"] for item in items(lines)] == asins(1)
    assert requested == [None]
    assert lines[-1] == {"type": "done", "state": {"incremental": True, "newestAsin": asins(1)[0]}}


@respx.mock
async def test_kindle_library_without_since_reports_newest() -> None:
    requested = mock_library()
    lines = await run()
    assert len(items(lines)) == 6
    assert requested == [None, "50"]
    assert lines[-1] == {"type": "done", "state": {"incremental": False, "newestAsin": asins(1)[0]}}


@respx.mock
async def test_kindle_library_next_call_accepts_the_reported_marker() -> None:
    mock_library()
    full = await run()
    marker = full[-1]["state"]["newestAsin"]
    second = await run({"since": marker})
    assert len(items(second)) == len(asins(1))  # only the first page again
    assert second[-1]["state"] == {"incremental": True, "newestAsin": marker}


@respx.mock
async def test_kindle_library_reads_in_purchase_order() -> None:
    route = respx.get(LIBRARY_URL).respond(200, json=library_page(2))
    await run({"since": "B0ZZZZZZZZ"})
    assert route.calls.last.request.url.params["sortType"] == "acquisition_desc"


@respx.mock
async def test_kindle_library_purchase_sorted_below_since_is_still_emitted() -> None:
    """If the order ever puts a newer purchase just below `since` (as `sortType=recency` does after reading activity),
    the whole page holding `since` still carries it."""
    page = library_page(1)
    known = page["itemsList"][0]
    bought = {**page["itemsList"][1], "asin": "B0NEWBUY01", "title": "Bought After"}
    page["itemsList"] = [known, bought, *page["itemsList"][2:]]
    del page["paginationToken"]
    respx.get(LIBRARY_URL).respond(200, json=page)
    lines = await run({"since": known["asin"]})
    assert "B0NEWBUY01" in [item["ebookAsin"] for item in items(lines)]
    assert lines[-1]["state"]["incremental"] is True


@respx.mock
async def test_kindle_library_newest_skips_an_invalid_asin() -> None:
    page = library_page(2)
    page["itemsList"][0]["asin"] = "not-an-asin"
    respx.get(LIBRARY_URL).respond(200, json=page)
    lines = await run()
    assert lines[-1]["state"] == {"incremental": False, "newestAsin": page["itemsList"][1]["asin"]}


@respx.mock
async def test_kindle_library_out_of_budget_ends_done_more() -> None:
    time = FakeTime()

    def side_effect(request: httpx.Request) -> httpx.Response:
        if request.url.params.get("paginationToken") is None:
            return httpx.Response(200, json=library_page(1))
        time.now = 299.5  # page 2 is throttled, and the 1 s backoff would end after the 300 s budget
        return httpx.Response(503)

    respx.get(LIBRARY_URL).mock(side_effect=side_effect)
    lines = await run(time=time)
    assert "error" not in types(lines)
    assert lines[-1] == {"type": "done", "retryAfterMs": 1000, "state": {"more": True}}
    assert len(items(lines)) == 3
    assert decode_b64_json(checkpoints(lines)[-1])["token"] == f"{asins(1)[0]}:50"


@respx.mock
async def test_kindle_library_empty_library_has_no_marker() -> None:
    respx.get(LIBRARY_URL).respond(200, json={"itemsList": []})
    lines = await run({"since": "B0TEST0001"})
    assert lines[-1] == {"type": "done", "state": {"incremental": False}}


@respx.mock
async def test_kindle_library_newest_survives_a_resume() -> None:
    time = FakeTime()
    requested = mock_library(time, yield_after_page_1=True)
    first = await run({"since": "B0ZZZZZZZZ"}, time=time)
    assert first[-1] == {"type": "done", "state": {"more": True}}
    cursor = checkpoints(first)[-1]
    second = await run({"since": "B0ZZZZZZZZ"}, cursor=cursor, time=FakeTime())
    assert requested == [None, "50"]  # the resumed call sends the upstream token only
    assert [item["ebookAsin"] for item in items(second)] == asins(2)
    assert second[-1] == {"type": "done", "state": {"incremental": False, "newestAsin": asins(1)[0]}}


@respx.mock
async def test_kindle_library_resumes_from_a_plain_token_cursor() -> None:
    requested = mock_library()
    lines = await run(cursor=encode({"op": OP, "token": "50", "done": 3}))
    assert requested == ["50"]
    assert len(items(lines)) == 3
    assert lines[-1] == {"type": "done", "state": {"incremental": False}}


@respx.mock
async def test_kindle_library_cursor_with_a_bad_marker_is_rejected() -> None:
    route = respx.get(LIBRARY_URL).respond(200, json=library_page(1))
    for token in ("../x:50", "B0TEST0001:", "b0test0001:50"):
        lines = await run(cursor=encode({"op": OP, "token": token, "done": 3}))
        assert lines == [{"type": "error", "code": "bad_request", "message": "invalid cursor", "retryable": False}]
    assert route.call_count == 0


async def test_kindle_library_bad_since_is_bad_request() -> None:
    for since in ("../../x", "b0test0001", "B0TEST0001,B0TEST0002", 12):
        lines = await run({"since": since})
        assert lines == [{"type": "error", "code": "bad_request", "message": "invalid args", "retryable": False}]
        assert types(lines) == ["error"]
