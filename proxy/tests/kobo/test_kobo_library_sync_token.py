"""`kobo.library {syncToken?}`: an incremental sync starts from the last sync's token."""

import base64
import copy
import json
from typing import Any

import httpx
import respx
from op_helpers import KOBO_TOKENS, FakeTime, checkpoints, fixture, items, run_lines, types

from dogear_proxy.contracts import CURSOR_MAX_CHARS, KoboLibraryArgs

SYNC_URL = "https://storeapi.kobo.com/v1/library/sync"
REFRESH_URL = "https://storeapi.kobo.com/v1/auth/refresh"
REFRESHED = {"TokenType": "Bearer", "AccessToken": "FAKE-KOBO-NEW", "RefreshToken": "FAKE-KOBO-ROTATED"}
PAGE = fixture("kobo", "library_page_1")


async def library(args: dict[str, Any], cursor: str | None = None) -> list[dict[str, Any]]:
    return await run_lines("kobo.library", "kobo", KOBO_TOKENS, args=args, cursor=cursor)


def last_page(next_token: str = "NEXT") -> httpx.Response:
    return httpx.Response(200, json=PAGE, headers={"x-kobo-synctoken": next_token})


def tokens_sent(route: respx.Route) -> list[str]:
    return [call.request.headers["x-kobo-synctoken"] for call in route.calls]


@respx.mock
async def test_kobo_library_starts_from_sync_token() -> None:
    route = respx.get(SYNC_URL).mock(return_value=last_page())
    lines = await library({"syncToken": "ABC"})
    assert tokens_sent(route) == ["ABC"]
    assert len(items(lines)) == 3
    assert lines[-1] == {"type": "done", "state": {"syncToken": "NEXT", "incremental": True}}


@respx.mock
async def test_kobo_library_without_sync_token_is_full() -> None:
    for args in ({}, {"syncToken": None}):
        route = respx.get(SYNC_URL).mock(return_value=last_page())
        lines = await library(args)
        assert tokens_sent(route) == [""]
        assert lines[-1] == {"type": "done", "state": {"syncToken": "NEXT", "incremental": False}}
        route.reset()


@respx.mock
async def test_kobo_library_cursor_overrides_sync_token_arg() -> None:
    def side_effect(request: httpx.Request) -> httpx.Response:
        if request.headers["x-kobo-synctoken"] == "ABC":
            return httpx.Response(200, json=PAGE, headers={"x-kobo-sync": "continue", "x-kobo-synctoken": "MID"})
        return last_page("END")

    route = respx.get(SYNC_URL).mock(side_effect=side_effect)
    cursor = checkpoints(await library({"syncToken": "ABC"}))[0]
    route.reset()
    lines = await library({"syncToken": "ABC"}, cursor=cursor)
    assert tokens_sent(route) == ["MID"]
    assert lines[-1] == {"type": "done", "state": {"syncToken": "END", "incremental": True}}


@respx.mock
async def test_kobo_library_empty_incremental_sync() -> None:
    respx.get(SYNC_URL).mock(return_value=httpx.Response(200, json=[], headers={"x-kobo-synctoken": "SAME"}))
    lines = await library({"syncToken": "SAME"})
    assert types(lines) == ["progress", "done"]
    assert lines[-1] == {"type": "done", "state": {"syncToken": "SAME", "incremental": True}}


async def test_kobo_library_rejects_empty_sync_token() -> None:
    lines = await library({"syncToken": ""})
    assert lines == [{"type": "error", "code": "bad_request", "message": "invalid args", "retryable": False}]


@respx.mock
async def test_kobo_library_refresh_mid_sync_tokens_before_the_next_items() -> None:
    """A refresh on page 2 sends `tokens` before any of page 2's items or progress: the client stores the rotated
    refresh token as soon as it reads the line."""
    refresh = respx.post(REFRESH_URL).respond(200, json=REFRESHED)
    respx.get(SYNC_URL).mock(
        side_effect=[
            httpx.Response(200, json=PAGE, headers={"x-kobo-sync": "continue", "x-kobo-synctoken": "MID"}),
            httpx.Response(401),
            last_page("END"),
        ]
    )
    lines = await library({"syncToken": "ABC"})
    assert refresh.call_count == 1
    assert types(lines) == ["item"] * 3 + ["progress", "checkpoint", "tokens"] + ["item"] * 3 + ["progress", "done"]
    assert lines[-1] == {"type": "done", "state": {"syncToken": "END", "incremental": True}}


# --- fix round 1 ----------------------------------------------------------------------------------------------------


def removed_entry(title: str = "Returned Title") -> dict[str, Any]:
    """The first recorded entitlement as a `ChangedEntitlement` whose book was returned (`IsRemoved: true`)."""
    entitlement = copy.deepcopy(PAGE[0]["NewEntitlement"])
    entitlement["BookEntitlement"]["IsRemoved"] = True
    entitlement["BookMetadata"]["Title"] = title
    return {"ChangedEntitlement": entitlement}


@respx.mock
async def test_kobo_library_removed_entitlement_is_not_owned() -> None:
    respx.get(SYNC_URL).mock(
        return_value=httpx.Response(200, json=[*PAGE, removed_entry()], headers={"x-kobo-synctoken": "NEXT"})
    )
    lines = await library({"syncToken": "ABC"})
    titles = [i["title"] for i in items(lines)]
    assert "Returned Title" not in titles
    assert len(titles) == 3
    authors = ", ".join(PAGE[0]["NewEntitlement"]["BookMetadata"]["Contributors"])  # comma-joined, like items
    assert lines[-1] == {
        "type": "done",
        "state": {
            "syncToken": "NEXT",
            "incremental": True,
            "removed": [{"key": "kobo_ebook", "title": "Returned Title", "authors": authors}],
        },
    }


@respx.mock
async def test_kobo_library_removed_books_are_reported_on_a_more_done() -> None:
    time = FakeTime()

    def side_effect(request: httpx.Request) -> httpx.Response:
        time.now += 290  # page 1 uses up the budget: the op yields after its checkpoint
        return httpx.Response(
            200, json=[removed_entry("Gone 1"), *PAGE], headers={"x-kobo-sync": "continue", "x-kobo-synctoken": "MID"}
        )

    respx.get(SYNC_URL).mock(side_effect=side_effect)
    lines = await run_lines("kobo.library", "kobo", KOBO_TOKENS, args={}, time=time)
    assert lines[-1]["state"]["more"] is True
    assert [r["title"] for r in lines[-1]["state"]["removed"]] == ["Gone 1"]
    assert len(items(lines)) == 3


@respx.mock
async def test_kobo_library_no_removed_key_without_removals() -> None:
    respx.get(SYNC_URL).mock(return_value=last_page())
    assert "removed" not in (await library({}))[-1]["state"]


@respx.mock
async def test_kobo_library_drops_a_sync_token_too_long_to_send_back() -> None:
    for length, kept in ((CURSOR_MAX_CHARS, True), (CURSOR_MAX_CHARS + 1, False)):
        token = "T" * length
        route = respx.get(SYNC_URL).mock(return_value=last_page(token))
        lines = await library({})
        assert lines[-1]["state"] == {"syncToken": token if kept else None, "incremental": False}
        route.reset()
    # what is emitted is always accepted back as the next sync's arg
    assert KoboLibraryArgs.model_validate({"syncToken": "T" * CURSOR_MAX_CHARS}).sync_token


# --- a sync token Kobo no longer accepts ----------------------------------------------------------------------------


def stale_then(*rest: httpx.Response, status: int = 400) -> list[httpx.Response]:
    return [httpx.Response(status), *rest]


@respx.mock
async def test_kobo_library_rejected_sync_token_falls_back_to_a_full_sync() -> None:
    route = respx.get(SYNC_URL).mock(side_effect=stale_then(last_page("FRESH")))
    lines = await library({"syncToken": "STALE"})
    assert tokens_sent(route) == ["STALE", ""]
    assert len(items(lines)) == 3
    assert lines[-1] == {"type": "done", "state": {"syncToken": "FRESH", "incremental": False}}


@respx.mock
async def test_kobo_library_full_sync_fallback_is_carried_across_a_continuation() -> None:
    more = httpx.Response(200, json=PAGE, headers={"x-kobo-sync": "continue", "x-kobo-synctoken": "MID"})
    route = respx.get(SYNC_URL).mock(side_effect=stale_then(more))
    cursor = checkpoints(await library({"syncToken": "STALE"}))[0]
    route.reset()
    route.side_effect = [last_page("END")]
    lines = await library({"syncToken": "STALE"}, cursor=cursor)
    assert tokens_sent(route) == ["MID"]
    assert lines[-1] == {"type": "done", "state": {"syncToken": "END", "incremental": False}}


@respx.mock
async def test_kobo_library_falls_back_only_once() -> None:
    route = respx.get(SYNC_URL).mock(side_effect=stale_then(httpx.Response(400)))
    lines = await library({"syncToken": "STALE"})
    assert tokens_sent(route) == ["STALE", ""]
    assert lines[-1]["type"] == "error"


@respx.mock
async def test_kobo_library_throttled_or_failing_sync_does_not_fall_back() -> None:
    for status in (429, 500, 503):
        route = respx.get(SYNC_URL).mock(side_effect=stale_then(last_page(), status=status))
        lines = await library({"syncToken": "ABC"})
        assert tokens_sent(route) == ["ABC"]
        assert lines[-1] == {"type": "error", "code": "upstream_error", "message": "Kobo is unavailable",
                             "retryable": True}  # fmt: skip
        route.reset()


@respx.mock
async def test_kobo_library_rejected_continuation_page_does_not_fall_back() -> None:
    def side_effect(request: httpx.Request) -> httpx.Response:
        if request.headers["x-kobo-synctoken"] == "ABC":
            return httpx.Response(200, json=PAGE, headers={"x-kobo-sync": "continue", "x-kobo-synctoken": "MID"})
        return httpx.Response(400)

    route = respx.get(SYNC_URL).mock(side_effect=side_effect)
    lines = await library({"syncToken": "ABC"})
    assert tokens_sent(route) == ["ABC", "MID"]  # a full sync now would repeat the items already sent
    assert lines[-1]["type"] == "error"


async def test_kobo_library_cursor_state_must_be_integers() -> None:
    for state in ({"fullSync": "yes"}, {"fullSync": True}, ["fullSync"]):
        raw = json.dumps({"op": "kobo.library", "token": "MID", "done": 3, "state": state}).encode()
        cursor = base64.urlsafe_b64encode(raw).decode().rstrip("=")
        lines = await library({"syncToken": "ABC"}, cursor=cursor)
        assert lines == [{"type": "error", "code": "bad_request", "message": "invalid cursor", "retryable": False}]
