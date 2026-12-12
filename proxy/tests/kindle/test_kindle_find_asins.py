"""`kindle.findAsins`: KWS searches replaying the recorded search fixtures (public titles, sanitized)."""

import asyncio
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
    warnings,
)

from dogear_proxy.contracts import MatchOutcome
from dogear_proxy.ops import kindle_ops
from dogear_proxy.ops.batch import args_fingerprint, encode_batch_cursor
from dogear_proxy.ops.registry import lookup
from dogear_proxy.retailers.amazon.kindle import KINDLE_UA

OP = "kindle.findAsins"
KWS_URL = "https://www.amazon.com/kindle-dbs/kws"
TOKEN_URL = "https://api.amazon.com/auth/token"
THROTTLED_MESSAGE = "Amazon is throttling Kindle requests; skipping the remaining Kindle lookups."
REJECTED_MESSAGE = (
    "Amazon rejected the Kindle session; skipping the remaining Kindle lookups. If this keeps happening, sign in to "
    "Amazon again."
)


def search_page(n: int = 1) -> Any:
    return fixture("kindle", f"search_page_{n}")


def first_item(n: int = 1) -> dict[str, Any]:
    item: dict[str, Any] = search_page(n)["items"][0]
    return item


def book(key: str, title: str, authors: str) -> dict[str, str]:
    return {"key": key, "title": title, "authors": authors}


def fixture_book(key: str = "1", n: int = 1) -> dict[str, str]:
    item = first_item(n)
    return book(key, item["title"], ", ".join(item["authors"]))


async def run(books: list[dict[str, str]], **kwargs: Any) -> list[dict[str, Any]]:
    tokens = kwargs.pop("tokens", AMAZON_TOKENS)
    return await run_lines(OP, "amazon", tokens, args={"books": books}, **kwargs)


@respx.mock
async def test_kindle_find_asins_found_from_fixture() -> None:
    respx.get(KWS_URL).respond(200, json=search_page(1))
    lines = await run([fixture_book()])
    item = first_item(1)
    assert len(item["asin"]) == 10
    assert item["iFile"].startswith("sample-image-")
    assert items(lines) == [
        {
            "key": "1",
            "status": "found",
            "reason": None,
            "ebookAsin": item["asin"],
            "audiobookIsbn": None,
            "imageUrl": f"https://m.media-amazon.com/images/I/{item['iFile']}",
        }
    ]
    assert_valid(lines, MatchOutcome)
    assert types(lines)[-1] == "done"


@respx.mock
async def test_kindle_find_asins_matches_a_later_item() -> None:
    page = search_page(2)
    later = page["items"][1]
    respx.get(KWS_URL).respond(200, json=page)
    lines = await run([book("k", later["title"], ", ".join(later["authors"]))])
    assert items(lines)[0]["ebookAsin"] == later["asin"]


@respx.mock
async def test_kindle_find_asins_request_shape_us() -> None:
    route = respx.get(KWS_URL).respond(200, json=search_page(1))
    item = first_item(1)
    await run([book("1", f"{item['title']}: A Novel (Book 1)", item["authors"][0])])
    request = route.calls.last.request
    assert request.url.params.multi_items() == [
        ("userCode", "AndroidKin"),
        ("deviceType", "A3VNNDO1I14V03"),
        ("node", "2671536011"),
        ("excludedNodes", ""),
        ("page", "1"),
        ("size", "20"),
        ("autoSpellCheck", "1"),
        ("rank", "r"),
        ("query", item["title"]),  # the normalized title
    ]
    assert request.headers["cookie"] == "session-id=FAKE-SESSION-ID; x-access-token=Atna|FAKE-OLD"
    assert request.headers["user-agent"] == KINDLE_UA
    assert request.headers["accept"] == "application/json"
    assert request.headers["x-adp-token"] == "FAKE-ADP-TOKEN"
    assert request.headers["x-adp-alg"] == "SHA256withRSA:1.0"
    assert request.headers["x-adp-signature"].endswith("Z")


@respx.mock
async def test_kindle_find_asins_omits_node_outside_us() -> None:
    route = respx.get("https://www.amazon.co.uk/kindle-dbs/kws").respond(200, json=search_page(1))
    await run([fixture_book()], tokens={**AMAZON_TOKENS, "locale": "uk"}, locale="uk")
    request = route.calls.last.request
    assert request.url.host == "www.amazon.co.uk"
    assert "node" not in request.url.params
    assert request.url.params["excludedNodes"] == ""


def test_kindle_store_hosts() -> None:
    hosts = lookup(OP, 1).hosts
    assert hosts("us") == frozenset({"www.amazon.com", "api.amazon.com"})
    assert hosts("jp") == frozenset({"www.amazon.co.jp", "api.amazon.co.jp"})
    assert hosts("br") == frozenset()


async def test_kindle_find_asins_br_is_bad_request() -> None:
    lines = await run([fixture_book()], tokens={**AMAZON_TOKENS, "locale": "br"}, locale="br")
    assert lines == [{"type": "error", "code": "bad_request", "message": "unsupported locale", "retryable": False}]


@respx.mock
async def test_kindle_find_asins_author_mismatch_is_no_match() -> None:
    respx.get(KWS_URL).respond(200, json=search_page(1))
    lines = await run([book("1", first_item(1)["title"], "Someone Else Entirely")])
    assert items(lines) == [
        {"key": "1", "status": "not_found", "reason": "no_match", "ebookAsin": None, "audiobookIsbn": None,
         "imageUrl": None}
    ]  # fmt: skip
    assert_valid(lines, MatchOutcome)


@respx.mock
async def test_kindle_find_asins_title_mismatch_is_no_match() -> None:
    respx.get(KWS_URL).respond(200, json=search_page(1))
    lines = await run([book("1", "A Different Book", ", ".join(first_item(1)["authors"]))])
    assert (items(lines)[0]["status"], items(lines)[0]["reason"]) == ("not_found", "no_match")


@respx.mock
@pytest.mark.parametrize("body", [{"items": []}, {}, {"items": None}])
async def test_kindle_find_asins_no_items_not_found(body: dict[str, Any]) -> None:
    respx.get(KWS_URL).respond(200, json=body)
    lines = await run([fixture_book()])
    assert (items(lines)[0]["status"], items(lines)[0]["reason"]) == ("not_found", "not_found")
    assert_valid(lines, MatchOutcome)


@respx.mock
async def test_kindle_find_asins_item_without_a_valid_asin_is_passed_over() -> None:
    page = search_page(1)
    good = dict(page["items"][0])
    page["items"] = [{**good, "asin": "not/an/asin"}, {**good, "asin": None}, good]
    respx.get(KWS_URL).respond(200, json=page)
    lines = await run([fixture_book()])
    assert items(lines)[0]["ebookAsin"] == good["asin"]


@respx.mock
async def test_kindle_find_asins_found_without_image() -> None:
    page = search_page(1)
    page["items"][0].pop("iFile")
    respx.get(KWS_URL).respond(200, json=page)
    lines = await run([fixture_book()])
    assert items(lines)[0]["status"] == "found"
    assert items(lines)[0]["imageUrl"] is None


@respx.mock
@pytest.mark.parametrize("title", ["(Untitled)", ": A Novel", "   "])
async def test_empty_normalized_title_kindle_no_request(title: str) -> None:
    route = respx.get(KWS_URL).respond(200, json=search_page(1))
    lines = await run([book("1", title, "Some Author")])
    assert route.call_count == 0
    assert (items(lines)[0]["status"], items(lines)[0]["reason"]) == ("not_found", "no_match")


@respx.mock
@pytest.mark.parametrize(
    "response",
    [
        httpx.Response(500),
        httpx.Response(404),
        httpx.Response(200, text="<html>not json"),
        httpx.Response(200, json=[]),
    ],
)
async def test_kindle_find_asins_failure_is_skip_unavailable_for_that_book(response: httpx.Response) -> None:
    respx.get(KWS_URL).mock(side_effect=[response, httpx.Response(200, json=search_page(1))])
    lines = await run([book("a", "Other", "Nobody"), fixture_book("b")], time=FakeTime())
    by_key = {item["key"]: item for item in items(lines)}
    assert (by_key["a"]["status"], by_key["a"]["reason"]) == ("skip", "unavailable")
    assert by_key["b"]["status"] == "found"
    assert types(lines)[-1] == "done"


@respx.mock
async def test_kindle_find_asins_network_error_is_skip_unavailable() -> None:
    respx.get(KWS_URL).mock(side_effect=httpx.ConnectError("boom"))
    lines = await run([fixture_book()])
    assert (items(lines)[0]["status"], items(lines)[0]["reason"]) == ("skip", "unavailable")
    assert types(lines)[-1] == "done"


@respx.mock
async def test_kindle_find_asins_concurrency_is_3() -> None:
    open_now = 0
    most = 0

    async def slow(request: httpx.Request) -> httpx.Response:
        nonlocal open_now, most
        open_now += 1
        most = max(most, open_now)
        await asyncio.sleep(0.02)
        open_now -= 1
        return httpx.Response(200, json=search_page(1))

    route = respx.get(KWS_URL).mock(side_effect=slow)
    books = [fixture_book(str(i)) for i in range(6)]
    lines = await run(books)
    assert route.call_count == 6
    assert most == 3
    assert len(items(lines)) == 6


@respx.mock
async def test_kindle_find_asins_throttle_gives_up_once() -> None:
    route = respx.get(KWS_URL).respond(503, text="automated access SENTINEL")
    time = FakeTime()
    lines = await run([fixture_book(str(i)) for i in range(5)], time=time)
    assert [(i["status"], i["reason"]) for i in items(lines)] == [("skip", "throttled")] * 5
    assert warnings(lines) == [{"type": "warning", "code": "throttled", "message": THROTTLED_MESSAGE}]
    # The first book's 4 attempts; at most the 2 other in-flight books' attempts before it gave up; none after.
    assert 4 <= route.call_count <= 4 + 2 * 3
    assert types(lines)[-1] == "done"
    assert lines[-1]["retryAfterMs"] > 0
    assert "SENTINEL" not in json.dumps(lines)
    assert_valid(lines, MatchOutcome)


@respx.mock
async def test_kindle_find_asins_backoff_then_success() -> None:
    respx.get(KWS_URL).mock(side_effect=[httpx.Response(429), httpx.Response(200, json=search_page(1))])
    time = FakeTime()
    lines = await run([fixture_book()], time=time)
    assert items(lines)[0]["status"] == "found"
    assert time.sleeps == [1.0]
    assert warnings(lines) == []


@respx.mock
@pytest.mark.parametrize("status", [401, 403])
async def test_kindle_find_asins_rejected_after_refresh_skips_rest(status: int) -> None:
    refresh = respx.post(TOKEN_URL).respond(200, json={"access_token": "Atna|FAKE-NEW", "expires_in": 3600})
    respx.get(KWS_URL).respond(status)
    lines = await run([fixture_book(str(i)) for i in range(4)])
    assert refresh.call_count == 1
    assert types(lines)[0] == "tokens"
    assert warnings(lines) == [{"type": "warning", "code": "kindle_rejected", "message": REJECTED_MESSAGE}]
    assert [(i["status"], i["reason"]) for i in items(lines)] == [("skip", "rejected")] * 4
    assert types(lines)[-1] == "done"
    assert "error" not in types(lines)


@respx.mock
async def test_kindle_find_asins_rejection_refreshes_once_then_succeeds() -> None:
    refresh = respx.post(TOKEN_URL).respond(200, json={"access_token": "Atna|FAKE-NEW", "expires_in": 3600})
    route = respx.get(KWS_URL).mock(side_effect=[httpx.Response(403), httpx.Response(200, json=search_page(1))])
    lines = await run([fixture_book()])
    assert refresh.call_count == 1
    assert types(lines)[0] == "tokens"
    assert items(lines)[0]["status"] == "found"
    assert "x-access-token=Atna|FAKE-NEW" in route.calls.last.request.headers["cookie"]


@respx.mock
async def test_kindle_find_asins_rejected_after_start_refresh() -> None:
    refresh = respx.post(TOKEN_URL).respond(200, json={"access_token": "Atna|FAKE-NEW", "expires_in": 3600})
    route = respx.get(KWS_URL).respond(403)
    lines = await run([fixture_book("a"), fixture_book("b")], tokens={**AMAZON_TOKENS, "accessTokenExpiresMs": 0})
    assert refresh.call_count == 1  # the up-front refresh is the one refresh
    assert route.call_count == 1
    assert [(i["status"], i["reason"]) for i in items(lines)] == [("skip", "rejected")] * 2
    assert [w["code"] for w in warnings(lines)] == ["kindle_rejected"]


@respx.mock
async def test_kindle_find_asins_dead_refresh_token_is_auth_expired() -> None:
    respx.post(TOKEN_URL).respond(400)
    respx.get(KWS_URL).respond(403)
    lines = await run([fixture_book()])
    assert lines[-1] == {"type": "error", "code": "auth_expired", "message": "Amazon session expired",
                         "retryable": False}  # fmt: skip


@respx.mock
async def test_kindle_find_asins_resumes_with_pace(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(kindle_ops, "FIND_ASINS_CONCURRENCY", 1)
    route = respx.get(KWS_URL).respond(200, json=search_page(1))
    books = [book(str(i), f"Title {i}", "Some Author") for i in range(3)]
    cursor = encode_batch_cursor(OP, 1, args_fingerprint([b["key"] for b in books]), {"paceMs": 2000})
    time = FakeTime()
    lines = await run(books, cursor=cursor, time=time)
    assert [i["key"] for i in items(lines)] == ["1", "2"]
    assert [call.request.url.params["query"] for call in route.calls] == ["Title 1", "Title 2"]
    assert time.sleeps == [2.0]
    states = [decode_b64_json(c) for c in checkpoints(lines)]
    assert [s["index"] for s in states] == [2, 3]
    assert all(s["state"]["paceMs"] >= 500 for s in states)
    assert lines[-1]["type"] == "done"
    assert "state" not in lines[-1]


@respx.mock
async def test_kindle_find_asins_cursor_for_other_books_is_rejected() -> None:
    cursor = encode_batch_cursor(OP, 1, args_fingerprint(["x", "y"]), {"paceMs": 500})
    lines = await run([fixture_book("1")], cursor=cursor)
    assert lines == [{"type": "error", "code": "bad_request", "message": "invalid cursor", "retryable": False}]


@respx.mock
async def test_kindle_find_asins_out_of_budget_ends_done_more() -> None:
    """A pacer wait that would pass the op's deadline ends the call with `done` + `more` (resume from the last
    checkpoint), not an error."""
    time = FakeTime()
    calls = 0

    def side_effect(request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        if calls == 1:
            return httpx.Response(200, json=search_page(1))
        time.now = 299.8  # the next slot would start after the 300 s budget
        return httpx.Response(503)

    respx.get(KWS_URL).mock(side_effect=side_effect)
    lines = await run([fixture_book("a"), fixture_book("b"), fixture_book("c")], time=time)
    assert lines[-1]["type"] == "done"
    assert lines[-1]["state"] == {"more": True}
    assert "error" not in types(lines)
    assert [i["key"] for i in items(lines)] == ["a"]
    assert decode_b64_json(checkpoints(lines)[-1])["index"] == 1


@respx.mock
async def test_kindle_find_asins_logs_nothing_secret(caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.DEBUG)
    respx.post(TOKEN_URL).respond(200, json={"access_token": "Atna|FAKE-NEW", "expires_in": 3600})
    respx.get(KWS_URL).mock(
        side_effect=[
            httpx.Response(403),
            httpx.Response(500, text="SENTINEL body"),
            httpx.Response(200, json=search_page(1)),
        ]
    )
    lines = await run([book("a", "Other", "Nobody"), fixture_book("b")])
    text = caplog.text + json.dumps([line for line in lines if line["type"] != "tokens"])
    for secret in ("FAKE-ADP-TOKEN", "FAKE-OLD", "FAKE-NEW", "FAKE-REFRESH", "FAKE-SESSION-ID", "SENTINEL", "PRIVATE"):
        assert secret not in text


# --- editions (I1): a translated edition must never be taken for the original -------------------------------------


def edition(title: str, asin_: str, authors: str = "Frank Herbert") -> dict[str, Any]:
    return {"title": title, "authors": [authors], "asin": asin_, "iFile": f"{asin_}.jpg", "handler": "ebook"}


DUNE = book("1", "Dune", "Frank Herbert")


@respx.mock
async def test_kindle_find_asins_italian_marked_only_match_is_not_found() -> None:
    respx.get(KWS_URL).respond(200, json={"items": [edition("Dune (Edizione Italiana)", "B0ITALIAN1")]})
    lines = await run([DUNE])
    assert (items(lines)[0]["status"], items(lines)[0]["reason"]) == ("not_found", "no_match")


@respx.mock
async def test_kindle_find_asins_mixed_editions_pick_english() -> None:
    respx.get(KWS_URL).respond(
        200,
        json={
            "items": [
                edition("Dune (Edizione Italiana)", "B0ITALIAN1"),
                edition("Dune (Spanish Edition)", "B0SPANISH1"),
                edition("Dune: Deluxe Edition", "B0ENGLISH1"),
                edition("Dune (German Edition)", "B0GERMAN01"),
            ]
        },
    )
    lines = await run([DUNE])
    assert items(lines)[0]["ebookAsin"] == "B0ENGLISH1"
    assert items(lines)[0]["imageUrl"] == "https://m.media-amazon.com/images/I/B0ENGLISH1.jpg"


@respx.mock
async def test_kindle_find_asins_unmarked_beats_english_marked_on_english_store() -> None:
    respx.get(KWS_URL).respond(
        200, json={"items": [edition("Dune (English Edition)", "B0MARKEDEN"), edition("Dune", "B0UNMARKED")]}
    )
    lines = await run([DUNE])
    assert items(lines)[0]["ebookAsin"] == "B0UNMARKED"


@respx.mock
async def test_kindle_find_asins_english_marked_kept_on_english_store() -> None:
    respx.get(KWS_URL).respond(
        200,
        json={
            "items": [edition("Dune (French Edition)", "B0FRENCH01"), edition("Dune (English Edition)", "B0MARKEDEN")]
        },
    )
    lines = await run([DUNE])
    assert items(lines)[0]["ebookAsin"] == "B0MARKEDEN"


@respx.mock
@pytest.mark.parametrize("title", ["Dune (Kindle Edition)", "Dune (40th Anniversary Edition)"])
async def test_kindle_find_asins_non_language_edition_is_kept(title: str) -> None:
    respx.get(KWS_URL).respond(200, json={"items": [edition(title, "B0KEPT0001")]})
    lines = await run([DUNE])
    assert items(lines)[0]["ebookAsin"] == "B0KEPT0001"


@respx.mock
@pytest.mark.parametrize("title", ["Dune (Deutsche Ausgabe)", "Dune (German Edition)"])
async def test_kindle_find_asins_store_language_marker_kept_on_non_english_store(title: str) -> None:
    respx.get("https://www.amazon.de/kindle-dbs/kws").respond(200, json={"items": [edition(title, "B0GERMAN01")]})
    lines = await run([DUNE], tokens={**AMAZON_TOKENS, "locale": "de"}, locale="de")
    assert items(lines)[0]["ebookAsin"] == "B0GERMAN01"


@respx.mock
async def test_kindle_find_asins_non_english_store_prefers_unmarked_then_store_language_then_english() -> None:
    url = "https://www.amazon.de/kindle-dbs/kws"
    tokens = {**AMAZON_TOKENS, "locale": "de"}
    italian, english, german = (
        edition("Dune (Edizione Italiana)", "B0ITALIAN1"),
        edition("Dune (English Edition)", "B0MARKEDEN"),
        edition("Dune (Deutsche Ausgabe)", "B0GERMAN01"),
    )
    route = respx.get(url).respond(200, json={"items": [italian, english, german]})
    assert items(await run([DUNE], tokens=tokens, locale="de"))[0]["ebookAsin"] == "B0GERMAN01"
    route.respond(200, json={"items": [italian, english]})
    assert items(await run([DUNE], tokens=tokens, locale="de"))[0]["ebookAsin"] == "B0MARKEDEN"
    route.respond(200, json={"items": [italian, german, edition("Dune", "B0UNMARKED")]})
    assert items(await run([DUNE], tokens=tokens, locale="de"))[0]["ebookAsin"] == "B0UNMARKED"
    route.respond(200, json={"items": [italian]})
    lines = await run([DUNE], tokens=tokens, locale="de")
    assert (items(lines)[0]["status"], items(lines)[0]["reason"]) == ("not_found", "no_match")


@respx.mock
async def test_kindle_find_asins_passes_over_items_that_are_not_ebooks() -> None:
    """Outside `us` KWS gets no store node; a matching result whose `handler` names another product (an audiobook,
    a paperback) is never taken as the Kindle ASIN. Results without a handler are kept, as before."""
    first = first_item(1)
    audiobook = {**first, "asin": "B0AUDIO001", "handler": "audible"}
    ebook = {**first, "asin": "B0EBOOK001"}
    respx.get(KWS_URL).respond(200, json={"items": [audiobook, ebook], "totalCount": 2})
    [outcome] = items(await run([fixture_book()]))
    assert outcome["ebookAsin"] == "B0EBOOK001"

    unlabeled = {key: value for key, value in first.items() if key != "handler"}
    respx.get(KWS_URL).respond(200, json={"items": [audiobook, unlabeled], "totalCount": 2})
    [outcome] = items(await run([fixture_book()]))
    assert outcome["ebookAsin"] == first["asin"]

    respx.get(KWS_URL).respond(200, json={"items": [audiobook], "totalCount": 1})
    [outcome] = items(await run([fixture_book()]))
    assert (outcome["status"], outcome["reason"]) == ("not_found", "no_match")
