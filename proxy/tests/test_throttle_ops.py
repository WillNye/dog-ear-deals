"""Uniform 429 handling in the search ops that had none (`kobo.search`, `chirp.search`, `librofm.findIsbns`): the
shared pacer (`retailers.pacing`) backs off and retries, the batch gives up after `PACE_ATTEMPTS` slow-downs with one
`throttled` warning, the cursor carries the pace (`state.paceMs`) and `done` carries `retryAfterMs`. Also
`librofm.price`'s give-up reporting `retryAfterMs`."""

from dataclasses import dataclass
from typing import Any

import httpx
import pytest
import respx
from op_helpers import (
    CHIRP_TOKENS,
    KOBO_TOKENS,
    LIBRO_TOKENS,
    FakeTime,
    checkpoints,
    decode_b64_json,
    fixture,
    items,
    run_lines,
    warnings,
)

from dogear_proxy.ops.batch import args_fingerprint, encode_batch_cursor


@dataclass(frozen=True)
class Search:
    op: str
    provider: str
    tokens: dict[str, Any]
    method: str
    url: str
    ok: dict[str, Any]
    book: dict[str, str]
    extra_args: dict[str, Any]
    warning: str
    fingerprint_prefix: str = ""

    def route(self) -> respx.Route:
        return respx.route(method=self.method, url=self.url)

    async def run(self, books: list[dict[str, str]], time: FakeTime, cursor: str | None = None) -> list[dict[str, Any]]:
        args = {"books": books, **self.extra_args}
        return await run_lines(self.op, self.provider, self.tokens, args=args, cursor=cursor, time=time)


SEARCHES = {
    "kobo": Search(
        "kobo.search", "kobo", KOBO_TOKENS, "GET", "https://storeapi.kobo.com/v1/products",
        fixture("kobo", "search_page_1"), {"key": "b1", "title": "Sample Title 1", "authors": "Sample Contributors 1"},
        {"format": "ebook"}, "Kobo is throttling requests", "ebook:",
    ),
    "chirp": Search(
        "chirp.search", "chirp", CHIRP_TOKENS, "POST", "https://api.chirpbooks.com/api/graphql",
        fixture("chirp", "search_page_1"), {"key": "b1", "title": "Sample DisplayTitle 1", "authors": "Sample Name 1"},
        {}, "Chirp is throttling requests",
    ),
    "librofm": Search(
        "librofm.findIsbns", "librofm", LIBRO_TOKENS, "GET", "https://libro.fm/api/v11/explore/search",
        fixture("librofm", "search_page_1"), {"key": "b1", "title": "Sample Title 1", "authors": "Sample Authors 1"},
        {}, "Libro.fm is throttling requests",
    ),
}  # fmt: skip


def more_books(search: Search, n: int) -> list[dict[str, str]]:
    return [{**search.book, "key": f"b{i}"} for i in range(1, n + 1)]


@respx.mock
@pytest.mark.parametrize("retailer", SEARCHES)
async def test_search_backs_off_on_429_then_succeeds(retailer: str) -> None:
    search = SEARCHES[retailer]
    route = search.route().mock(side_effect=[httpx.Response(429), httpx.Response(200, json=search.ok)])
    time = FakeTime()
    lines = await search.run([search.book], time)
    (outcome,) = items(lines)
    assert outcome["status"] in ("priced", "found")
    assert route.call_count == 2
    assert time.sleeps == [1.0]
    assert warnings(lines) == []
    assert decode_b64_json(checkpoints(lines)[-1])["state"]["paceMs"] == 900  # eased back after the success
    assert lines[-1] == {"type": "done", "retryAfterMs": 900}


@respx.mock
@pytest.mark.parametrize("retailer", SEARCHES)
async def test_search_persistent_429_gives_the_batch_up_once(retailer: str) -> None:
    search = SEARCHES[retailer]
    route = search.route().respond(429)
    time = FakeTime()
    books = more_books(search, 12)  # more than the concurrency: the last ones never send a request
    lines = await search.run(books, time)
    assert len(items(lines)) == 12
    assert {(i["status"], i["reason"]) for i in items(lines)} == {("skip", "throttled")}
    assert warnings(lines) == [{"type": "warning", "code": "throttled", "message": search.warning}]
    assert route.call_count < 12 * 4
    assert lines[-1] == {"type": "done", "retryAfterMs": 8000}


@respx.mock
@pytest.mark.parametrize("retailer", SEARCHES)
async def test_search_resumes_at_the_carried_pace(retailer: str) -> None:
    search = SEARCHES[retailer]
    search.route().respond(200, json=search.ok)
    books = more_books(search, 2)
    keys = [f"{search.fingerprint_prefix}{b['key']}" for b in books]
    state = {"paceMs": 4000, **({"authDropped": 0} if retailer == "chirp" else {})}
    cursor = encode_batch_cursor(search.op, 0, args_fingerprint(keys), state)
    time = FakeTime()
    lines = await search.run(books, time, cursor=cursor)
    assert len(items(lines)) == 2
    assert time.sleeps == [4.0]  # the second start waits out the carried pace
    assert lines[-1]["retryAfterMs"] == round(4000 * 0.9 * 0.9)


@respx.mock
@pytest.mark.parametrize("retailer", SEARCHES)
async def test_search_unthrottled_is_never_paced(retailer: str) -> None:
    search = SEARCHES[retailer]
    search.route().respond(200, json=search.ok)
    time = FakeTime()
    lines = await search.run(more_books(search, 5), time)
    assert len(items(lines)) == 5
    assert time.sleeps == []
    assert lines[-1] == {"type": "done"}


@respx.mock
async def test_librofm_price_give_up_reports_retry_after() -> None:
    respx.get(url__startswith="https://libro.fm/api/v11/explore/audiobook_details").respond(429)
    lines = await run_lines(
        "librofm.price", "librofm", LIBRO_TOKENS, args={"isbns": ["9780000000001"]}, time=FakeTime()
    )
    assert [(i["status"], i["reason"]) for i in items(lines)] == [("skip", "throttled")]
    assert lines[-1] == {"type": "done", "retryAfterMs": 8000}
