"""Library ops replaying the Task 8 fixtures. Where a retailer has only one recorded page, page 2 is built here from
page-1 items with new titles; the committed fixtures are never changed."""

import base64
import copy
import json
import logging
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import httpx
import pytest
import respx
from conftest import GOOD_SESSION, app_client, ndjson, op_body

from dogear_proxy.http_client import HttpClient
from dogear_proxy.ops.registry import lookup
from dogear_proxy.retailers import digits_only, isbn13
from dogear_proxy.schemas import OpRequest
from dogear_proxy.stream import run_op

FIXTURES = Path(__file__).parent / "fixtures"
SESSION = {"x-dogear-session": GOOD_SESSION}
KEY_PEM = json.loads((FIXTURES / "golden/amazon_signature.json").read_text())["key_pem"]
FAR_FUTURE_MS = 9_999_999_999_999

AMAZON = {
    "locale": "us",
    "adpToken": "FAKE-ADP-TOKEN",
    "devicePrivateKey": KEY_PEM,
    "accessToken": "Atna|FAKE-OLD",
    "accessTokenExpiresMs": FAR_FUTURE_MS,
    "refreshToken": "Atnr|FAKE-REFRESH",
    "websiteCookies": {"session-id": "FAKE-SESSION-ID"},
    "storeAuthenticationCookie": None,
    "deviceSerial": "0123456789ABCDEF0123456789ABCDEF",
}
CHIRP = {"token": "FAKE-CHIRP-TOKEN"}
LIBRO = {"accessToken": "FAKE-LIBRO-TOKEN"}
KOBO = {
    "deviceId": "0123456789abcdef" * 4,
    "serialNumber": "fedcba9876543210" * 2,
    "accessToken": "FAKE-KOBO-ACCESS",
    "refreshToken": "FAKE-KOBO-REFRESH",
    "userKey": "FAKE-USER-KEY",
    "userId": "FAKE-USER-ID",
}

AUDIBLE_URL = "https://api.audible.com/1.0/library"
KINDLE_URL = "https://read.amazon.com/kindle-library/search"
AMAZON_TOKEN_URL = "https://api.amazon.com/auth/token"
CHIRP_URL = "https://api.chirpbooks.com/api/graphql"
LIBRO_URL = "https://libro.fm/api/v11/library"
KOBO_URL = "https://storeapi.kobo.com/v1/library/sync"
KOBO_REFRESH_URL = "https://storeapi.kobo.com/v1/auth/refresh"

OPS = {
    "audible": ("audible.library", "amazon", AMAZON),
    "kindle": ("kindle.library", "amazon", AMAZON),
    "chirp": ("chirp.library", "chirp", CHIRP),
    "librofm": ("librofm.library", "librofm", LIBRO),
    "kobo": ("kobo.library", "kobo", KOBO),
}
RETAILERS = list(OPS)


def page(retailer: str, n: int) -> Any:
    return json.loads((FIXTURES / retailer / f"library_page_{n}.json").read_text())


def retitled(obj: Any, prefix: str = "Page2") -> Any:
    """A copy of `obj` whose sample titles are renamed, standing in for a page the recorder didn't capture."""
    text = json.dumps(obj)
    for old in ("Sample Title", "Sample DisplayTitle"):
        text = text.replace(old, f"{prefix} {old.removeprefix('Sample ')}")
    return json.loads(text)


class FakeTime:
    """Injected clock and sleep: sleeping only advances the clock, and every wait is recorded."""

    def __init__(self) -> None:
        self.now = 0.0
        self.sleeps: list[float] = []

    def clock(self) -> float:
        return self.now

    async def sleep(self, seconds: float) -> None:
        self.sleeps.append(seconds)
        self.now += seconds


async def run(
    op: str,
    provider: str,
    tokens: dict[str, Any] | None,
    *,
    cursor: str | None = None,
    time: FakeTime | None = None,
    locale: str = "us",
) -> list[dict[str, Any]]:
    time = time or FakeTime()
    req = OpRequest.model_validate(
        {"op": op, "v": 1, "locale": locale, "cursor": cursor, "tokens": {provider: tokens} if tokens else {}}
    )
    chunks = [c async for c in run_op(lookup(op, 1), req, HttpClient, clock=time.clock, sleep=time.sleep)]
    return [json.loads(c) for c in chunks]


def types(lines: list[dict[str, Any]]) -> list[str]:
    return [line["type"] for line in lines]


def titles(lines: list[dict[str, Any]]) -> list[str]:
    return [line["data"]["title"] for line in lines if line["type"] == "item"]


def checkpoints(lines: list[dict[str, Any]]) -> list[str]:
    return [line["cursor"] for line in lines if line["type"] == "checkpoint"]


def decode_cursor(cursor: str) -> Any:
    return json.loads(base64.urlsafe_b64decode(cursor + "=" * (-len(cursor) % 4)))


def encode_cursor(obj: Any) -> str:
    return base64.urlsafe_b64encode(json.dumps(obj).encode()).decode().rstrip("=")


# --- two-page scenarios, one per retailer -------------------------------------------------------------------------


@dataclass
class Scenario:
    page_titles: list[list[str]]
    requested: list[Any] = field(default_factory=list)  # which page each library request asked for


def _respond(status: int, body: Any, headers: dict[str, str] | None = None) -> httpx.Response:
    if status != 200:
        return httpx.Response(status, json={"error": "UPSTREAM-SENTINEL"})
    return httpx.Response(200, json=body, headers=headers or {})


def audible_bulk_page(count: int) -> dict[str, Any]:
    items = page("audible", 1)["items"]
    bulk = []
    for i in range(count):
        item = copy.deepcopy(items[i % len(items)])
        item["title"] = f"Bulk Title {i}"
        bulk.append(item)
    return {"items": bulk, "response_groups": ["always-returned"]}


def setup_audible(page2_status: int = 200, *, total_header: bool = True) -> Scenario:
    first, second = audible_bulk_page(1000), page("audible", 1)
    headers = {"total-count": str(1000 + len(second["items"]))} if total_header else {}
    scenario = Scenario([[i["title"] for i in first["items"]], [i["title"] for i in second["items"]]])

    def side_effect(request: httpx.Request) -> httpx.Response:
        n = int(request.url.params["page"])
        scenario.requested.append(n)
        return _respond(200, first, headers) if n == 1 else _respond(page2_status, second, headers)

    respx.get(AUDIBLE_URL).mock(side_effect=side_effect)
    return scenario


def setup_kindle(page2_status: int = 200) -> Scenario:
    first, second = page("kindle", 1), page("kindle", 2)
    scenario = Scenario([[i["title"] for i in first["itemsList"]], [i["title"] for i in second["itemsList"]]])

    def side_effect(request: httpx.Request) -> httpx.Response:
        token = request.url.params.get("paginationToken")
        scenario.requested.append(token)
        return _respond(200, first) if token is None else _respond(page2_status, second)

    respx.get(KINDLE_URL).mock(side_effect=side_effect)
    return scenario


def setup_chirp(page2_status: int = 200) -> Scenario:
    first = page("chirp", 1)
    second = retitled(first)
    empty = page("chirp", 2)  # the real end condition: an empty page
    pages = {1: (200, first), 2: (page2_status, second), 3: (200, empty)}

    def titles_of(body: Any) -> list[str]:
        return [i["audiobook"]["displayTitle"] for i in body["data"]["currentUserAudiobooks"]]

    scenario = Scenario([titles_of(first), titles_of(second)])

    def side_effect(request: httpx.Request) -> httpx.Response:
        n = json.loads(request.content)["variables"]["page"]
        scenario.requested.append(n)
        return _respond(*pages[n])

    respx.post(CHIRP_URL).mock(side_effect=side_effect)
    return scenario


def setup_librofm(page2_status: int = 200) -> Scenario:
    first = {**page("librofm", 1), "total_pages": 2}
    second = {**retitled(first), "page": 2}
    scenario = Scenario([[i["title"] for i in first["audiobooks"]], [i["title"] for i in second["audiobooks"]]])

    def side_effect(request: httpx.Request) -> httpx.Response:
        n = int(request.url.params["page"])
        scenario.requested.append(n)
        return _respond(200, first) if n == 1 else _respond(page2_status, second)

    respx.get(LIBRO_URL).mock(side_effect=side_effect)
    return scenario


def kobo_page_2() -> list[Any]:
    """New entitlements built from page 1: two e-books and one audiobook."""
    entries: list[Any] = retitled(page("kobo", 1))
    audiobook = entries[2]["NewEntitlement"]
    audiobook["AudiobookMetadata"] = audiobook.pop("BookMetadata")
    audiobook["AudiobookEntitlement"] = audiobook.pop("BookEntitlement")
    return entries


def setup_kobo(page2_status: int = 200, second: list[Any] | None = None) -> Scenario:
    first = page("kobo", 1)
    second = kobo_page_2() if second is None else second

    def titles_of(entries: list[Any]) -> list[str]:
        out = []
        for entry in entries:
            ent = entry.get("NewEntitlement") or entry.get("ChangedEntitlement") or {}
            out += [ent[k]["Title"] for k in ("BookMetadata", "AudiobookMetadata") if k in ent]
        return out

    scenario = Scenario([titles_of(first), titles_of(second)])

    def side_effect(request: httpx.Request) -> httpx.Response:
        token = request.headers["x-kobo-synctoken"]
        scenario.requested.append(token)
        if token == "":
            return _respond(200, first, {"x-kobo-sync": "continue", "x-kobo-synctoken": "PAGE-TOKEN-1"})
        assert token == "PAGE-TOKEN-1"
        return _respond(page2_status, second, {"x-kobo-synctoken": "PAGE-TOKEN-2"})

    respx.get(KOBO_URL).mock(side_effect=side_effect)
    return scenario


SETUPS: dict[str, Callable[..., Scenario]] = {
    "audible": setup_audible,
    "kindle": setup_kindle,
    "chirp": setup_chirp,
    "librofm": setup_librofm,
    "kobo": setup_kobo,
}


# --- per-retailer streaming, resume and failure ------------------------------------------------------------------


@respx.mock
@pytest.mark.parametrize("retailer", RETAILERS)
async def test_library_streams_items(retailer: str) -> None:
    op, provider, tokens = OPS[retailer]
    scenario = SETUPS[retailer]()
    lines = await run(op, provider, tokens)
    first, second = scenario.page_titles
    assert titles(lines) == first + second
    assert types(lines)[-1] == "done"
    # Chirp only learns the library ended from a third, empty page (its real end condition).
    tail = ["checkpoint", "progress", "done"] if retailer == "chirp" else ["done"]
    assert types(lines) == (
        ["item"] * len(first) + ["progress", "checkpoint"] + ["item"] * len(second) + ["progress"] + tail
    )
    progress = [line["done"] for line in lines if line["type"] == "progress"]
    assert progress[:2] == [len(first), len(first) + len(second)]


@respx.mock
@pytest.mark.parametrize("retailer", RETAILERS)
async def test_library_resumes_from_cursor(retailer: str) -> None:
    op, provider, tokens = OPS[retailer]
    scenario = SETUPS[retailer]()
    cursor = checkpoints(await run(op, provider, tokens))[0]
    scenario.requested.clear()
    lines = await run(op, provider, tokens, cursor=cursor)
    assert titles(lines) == scenario.page_titles[1]
    assert types(lines)[-1] == "done"
    assert len(scenario.requested) == len(set(scenario.requested))  # page 1 is not fetched again
    assert scenario.requested[0] != (None if retailer == "kindle" else "" if retailer == "kobo" else 1)
    progress = [line for line in lines if line["type"] == "progress"]
    assert progress[-1]["done"] == sum(len(t) for t in scenario.page_titles)  # progress counts across resumes


@respx.mock
@pytest.mark.parametrize("retailer", RETAILERS)
async def test_non_2xx_page_errors(retailer: str) -> None:
    op, provider, tokens = OPS[retailer]
    scenario = SETUPS[retailer](page2_status=500)
    lines = await run(op, provider, tokens)
    assert titles(lines) == scenario.page_titles[0]
    assert types(lines)[-2:] == ["checkpoint", "error"]
    assert lines[-1]["code"] == "upstream_error"
    assert lines[-1]["retryable"] is True
    assert "SENTINEL" not in json.dumps(lines)


@respx.mock
@pytest.mark.parametrize("retailer", RETAILERS)
async def test_cursor_is_opaque_and_holds_no_tokens(retailer: str) -> None:
    op, provider, tokens = OPS[retailer]
    SETUPS[retailer]()
    cursor = checkpoints(await run(op, provider, tokens))[0]
    decoded = decode_cursor(cursor)
    assert isinstance(decoded, dict)
    assert "page" in decoded or "token" in decoded
    assert "FAKE" not in json.dumps(decoded)


@pytest.mark.parametrize("retailer", RETAILERS)
@pytest.mark.parametrize(
    "cursor",
    [
        "!!!not-base64!!!",
        encode_cursor("just a string")[:-2] + "@@",
        base64.urlsafe_b64encode(b"\xff\xfe not json").decode(),
        encode_cursor([1, 2]),
        encode_cursor({"op": "someone.else", "page": 2, "done": 3}),
        encode_cursor({"page": -1}),
    ],
)
async def test_bad_cursor_is_bad_request(retailer: str, cursor: str) -> None:
    op, provider, tokens = OPS[retailer]
    lines = await run(op, provider, tokens, cursor=cursor)
    assert lines == [{"type": "error", "code": "bad_request", "message": "invalid cursor", "retryable": False}]


@respx.mock
@pytest.mark.parametrize("retailer", RETAILERS)
async def test_foreign_cursor_is_bad_request(retailer: str) -> None:
    other = "chirp" if retailer != "chirp" else "kobo"
    op, provider, tokens = OPS[other]
    SETUPS[other]()
    cursor = checkpoints(await run(op, provider, tokens))[0]
    op, provider, tokens = OPS[retailer]
    lines = await run(op, provider, tokens, cursor=cursor)
    assert lines[-1] == {"type": "error", "code": "bad_request", "message": "invalid cursor", "retryable": False}


@pytest.mark.parametrize("retailer", RETAILERS)
async def test_missing_tokens_is_bad_request(retailer: str) -> None:
    op, provider, _ = OPS[retailer]
    lines = await run(op, provider, None)
    assert lines == [{"type": "error", "code": "bad_request", "message": "tokens required", "retryable": False}]


@pytest.mark.parametrize("retailer", RETAILERS)
async def test_invalid_tokens_is_bad_request(retailer: str) -> None:
    op, provider, _ = OPS[retailer]
    lines = await run(op, provider, {"unexpected": "SECRET-SENTINEL"})
    assert lines == [{"type": "error", "code": "bad_request", "message": "invalid tokens", "retryable": False}]


@respx.mock
@pytest.mark.parametrize("retailer", RETAILERS)
async def test_through_the_app(retailer: str, caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.DEBUG)
    op, provider, tokens = OPS[retailer]
    scenario = SETUPS[retailer]()
    async with app_client() as client:
        resp = await client.post("/v1/op", json=op_body(op, args={}, tokens={provider: tokens}), headers=SESSION)
    lines = ndjson(resp)
    assert titles(lines) == scenario.page_titles[0] + scenario.page_titles[1]
    for secret in ("FAKE-ADP-TOKEN", "FAKE-OLD", "FAKE-CHIRP", "FAKE-LIBRO", "FAKE-KOBO", "FAKE-SESSION-ID"):
        assert secret not in caplog.text


# --- items ----------------------------------------------------------------------------------------------------------


@respx.mock
async def test_audible_items_and_real_single_page() -> None:
    respx.get(AUDIBLE_URL).respond(200, json=page("audible", 1), headers={"total-count": "201"})
    lines = await run("audible.library", "amazon", AMAZON)
    assert types(lines) == ["item"] * 3 + ["progress", "done"]
    assert lines[0]["data"] == {
        "retailer": "audible",
        "format": "audiobook",
        "title": "Sample Title 1",
        "authors": "Sample Name 3",
        "ebookAsin": None,
        "audiobookIsbn": None,
        "imageUrl": "https://example.invalid/cover.jpg",
    }
    assert lines[3] == {"type": "progress", "done": 3, "total": 201}


@respx.mock
async def test_audible_two_pages_without_total_header() -> None:
    scenario = setup_audible(total_header=False)
    lines = await run("audible.library", "amazon", AMAZON)
    assert titles(lines) == scenario.page_titles[0] + scenario.page_titles[1]
    assert scenario.requested == [1, 2]


@respx.mock
async def test_audible_request_is_signed_with_page_size_1000() -> None:
    route = respx.get(AUDIBLE_URL).respond(200, json=page("audible", 1), headers={"total-count": "3"})
    await run("audible.library", "amazon", AMAZON)
    request = route.calls.last.request
    assert request.url.params["num_results"] == "1000"
    assert request.url.params["page"] == "1"
    assert request.url.params["response_groups"] == (
        "contributors, media, product_attrs, product_desc, product_extended_attrs"
    )
    assert request.headers["x-adp-token"] == "FAKE-ADP-TOKEN"
    assert request.headers["x-adp-alg"] == "SHA256withRSA:1.0"
    assert request.headers["x-adp-signature"].endswith("Z")


@respx.mock
async def test_kindle_items_and_request() -> None:
    route = respx.get(KINDLE_URL).respond(200, json=page("kindle", 2))
    lines = await run("kindle.library", "amazon", AMAZON)
    assert lines[0]["data"] == {
        "retailer": "kindle",
        "format": "ebook",
        "title": "Sample Title 4",
        "authors": "Sample Authors 3",
        "ebookAsin": "B0TEST0004",
        "audiobookIsbn": None,
        "imageUrl": None,
    }
    request = route.calls.last.request
    params = dict(request.url.params)
    assert params == {
        "query": "",
        "libraryType": "BOOKS",
        "sortType": "acquisition_desc",
        "resourceType": "EBOOK",
        "querySize": "50",
    }
    assert request.headers["user-agent"] == "Mozilla/5.0 (Linux; Android 10; Kindle) AppleWebKit/537.3"
    assert request.headers["cookie"] == "session-id=FAKE-SESSION-ID; x-access-token=Atna|FAKE-OLD"
    assert request.headers["x-adp-token"] == "FAKE-ADP-TOKEN"


@respx.mock
async def test_kindle_sends_pagination_token_and_paces_pages() -> None:
    scenario = setup_kindle()
    time = FakeTime()
    await run("kindle.library", "amazon", AMAZON, time=time)
    assert scenario.requested == [None, "50"]
    assert time.sleeps == [0.5]  # request starts are spaced by the 0.5 s starting interval


@respx.mock
async def test_chirp_items_and_request() -> None:
    route = respx.post(CHIRP_URL).mock(
        side_effect=[httpx.Response(200, json=page("chirp", 1)), httpx.Response(200, json=page("chirp", 2))]
    )
    lines = await run("chirp.library", "chirp", CHIRP)
    assert types(lines) == ["item"] * 3 + ["progress", "checkpoint", "progress", "done"]
    assert lines[0]["data"] == {
        "retailer": "chirp",
        "format": "audiobook",
        "title": "Sample DisplayTitle 1",
        "authors": "Sample Name 1",
        "ebookAsin": None,
        "audiobookIsbn": None,
        "imageUrl": "https://example.invalid/cover.jpg",
    }
    request = route.calls[0].request
    body = json.loads(request.content)
    assert body["operationName"] == "AndroidCurrentUserAudiobooks"
    assert body["variables"] == {"page": 1, "pageSize": 15}
    assert "currentUserAudiobooks(page: $page, pageSize: $pageSize, sort: TITLE_A_Z" in body["query"]
    assert request.headers["user-agent"] == "ChirpBooks/5.20.2 (Android)"
    assert request.headers["authorization"] == "Bearer FAKE-CHIRP-TOKEN"


@respx.mock
@pytest.mark.parametrize("status", [200, 401])
async def test_chirp_rejected_token_is_auth_expired(status: int) -> None:
    respx.post(CHIRP_URL).respond(status, json={"errors": [{"code": "token_invalid"}]})
    lines = await run("chirp.library", "chirp", CHIRP)
    assert lines == [{"type": "error", "code": "auth_expired", "message": "Chirp session expired", "retryable": False}]


@respx.mock
async def test_librofm_items_and_request() -> None:
    route = respx.get(LIBRO_URL).respond(200, json=page("librofm", 1))
    lines = await run("librofm.library", "librofm", LIBRO)
    assert types(lines) == ["item"] * 3 + ["progress", "done"]
    assert lines[0]["data"] == {
        "retailer": "librofm",
        "format": "audiobook",
        "title": "Sample Title 1",
        "authors": "Sample Authors 1",
        "ebookAsin": None,
        "audiobookIsbn": "9780000000001",
        "imageUrl": "https://example.invalid/cover.jpg",
    }
    request = route.calls.last.request
    assert request.url.params["page"] == "1"
    assert request.headers["authorization"] == "Bearer FAKE-LIBRO-TOKEN"
    assert request.headers["x-librofm-appver"] == "7.6.1"


@respx.mock
async def test_librofm_401_is_auth_expired() -> None:
    respx.get(LIBRO_URL).respond(401, json={})
    lines = await run("librofm.library", "librofm", LIBRO)
    assert lines == [
        {"type": "error", "code": "auth_expired", "message": "Libro.fm session expired", "retryable": False}
    ]


@respx.mock
async def test_kobo_items_both_formats_and_done_state() -> None:
    setup_kobo()
    lines = await run("kobo.library", "kobo", KOBO)
    items = [line["data"] for line in lines if line["type"] == "item"]
    assert items[0] == {
        "retailer": "kobo_ebook",
        "format": "ebook",
        "title": "Sample Title 1",
        "authors": "Sample Contributors 1",
        "ebookAsin": None,
        "audiobookIsbn": None,
        "imageUrl": None,
    }
    assert [(i["retailer"], i["format"]) for i in items[3:]] == [
        ("kobo_ebook", "ebook"),
        ("kobo_ebook", "ebook"),
        ("kobo_audiobook", "audiobook"),
    ]
    assert lines[-1] == {"type": "done", "state": {"syncToken": "PAGE-TOKEN-2", "incremental": False}}


@respx.mock
async def test_kobo_real_page_2_skips_changed_product_metadata() -> None:
    scenario = setup_kobo(second=page("kobo", 2))
    lines = await run("kobo.library", "kobo", KOBO)
    assert scenario.page_titles[1] == []
    assert titles(lines) == scenario.page_titles[0]
    assert lines[-1] == {"type": "done", "state": {"syncToken": "PAGE-TOKEN-2", "incremental": False}}


@respx.mock
async def test_kobo_request_headers() -> None:
    route = respx.get(KOBO_URL).respond(200, json=[])
    lines = await run("kobo.library", "kobo", KOBO)
    assert lines[-1] == {"type": "done", "state": {"syncToken": None, "incremental": False}}
    request = route.calls.last.request
    assert dict(request.url.params) == {"DownloadUrlFilter": "Generic", "PrioritizeRecentReads": "false"}
    assert request.headers["authorization"] == "Bearer FAKE-KOBO-ACCESS"
    assert request.headers["x-kobo-synctoken"] == ""
    assert request.headers["user-agent"].endswith("(Kobo Touch 0373/4.38.23171)")


@respx.mock
async def test_kobo_repeated_sync_token_stops() -> None:
    respx.get(KOBO_URL).respond(200, json=[], headers={"x-kobo-sync": "continue", "x-kobo-synctoken": ""})
    lines = await run("kobo.library", "kobo", KOBO)
    assert lines[-1]["type"] == "error"
    assert lines[-1]["code"] == "upstream_error"


def test_digits_only() -> None:
    assert digits_only(9780000000001) == "9780000000001"
    assert digits_only("978-1-2345-6789-7") == "9781234567897"
    assert digits_only("9780000000002.0") == "9780000000002"
    assert digits_only(9780000000002.0) == "9780000000002"
    for empty in (None, "", "N/A", True):
        assert digits_only(empty) is None


# --- tokens, backoff and budget ------------------------------------------------------------------------------------


@respx.mock
@pytest.mark.parametrize("retailer", ["audible", "kindle"])
async def test_amazon_refresh_emits_tokens_first(retailer: str) -> None:
    op, provider, tokens = OPS[retailer]
    refresh = respx.post(AMAZON_TOKEN_URL).respond(200, json={"access_token": "Atna|FAKE-NEW", "expires_in": 3600})
    SETUPS[retailer]()
    lines = await run(op, provider, {**tokens, "accessTokenExpiresMs": 0})
    assert lines[0]["type"] == "tokens"
    assert lines[0]["provider"] == "amazon"
    assert lines[0]["tokens"]["accessToken"] == "Atna|FAKE-NEW"
    assert lines[0]["tokens"]["accessTokenExpiresMs"] > 0
    assert types(lines).count("tokens") == 1
    assert types(lines)[-1] == "done"
    assert refresh.call_count == 1
    if retailer == "kindle":
        assert "x-access-token=Atna|FAKE-NEW" in respx.calls.last.request.headers["cookie"]


@respx.mock
@pytest.mark.parametrize("retailer", ["audible", "kindle"])
@pytest.mark.parametrize("status", [401, 403])
async def test_amazon_rejection_refreshes_once_then_retries(retailer: str, status: int) -> None:
    op, provider, tokens = OPS[retailer]
    refresh = respx.post(AMAZON_TOKEN_URL).respond(200, json={"access_token": "Atna|FAKE-NEW", "expires_in": 3600})
    url = AUDIBLE_URL if retailer == "audible" else KINDLE_URL
    body = page(retailer, 1) if retailer == "audible" else page("kindle", 2)
    respx.get(url).mock(side_effect=[httpx.Response(status), httpx.Response(200, json=body)])
    lines = await run(op, provider, tokens)
    assert types(lines)[0] == "tokens"
    assert types(lines)[-1] == "done"
    assert len(titles(lines)) == 3
    assert refresh.call_count == 1


@respx.mock
@pytest.mark.parametrize("retailer", ["audible", "kindle"])
@pytest.mark.parametrize("status", [401, 403])
async def test_amazon_rejection_after_refresh_is_auth_expired(retailer: str, status: int) -> None:
    op, provider, tokens = OPS[retailer]
    refresh = respx.post(AMAZON_TOKEN_URL).respond(200, json={"access_token": "Atna|FAKE-NEW", "expires_in": 3600})
    respx.get(AUDIBLE_URL if retailer == "audible" else KINDLE_URL).respond(status)
    lines = await run(op, provider, {**tokens, "accessTokenExpiresMs": 0})
    assert types(lines) == ["tokens", "error"]
    assert lines[-1] == {
        "type": "error",
        "code": "auth_expired",
        "message": "Amazon session expired",
        "retryable": False,
    }
    assert refresh.call_count == 1


@pytest.mark.parametrize("retailer", ["audible", "kindle"])
async def test_amazon_unsupported_locale_is_bad_request(retailer: str) -> None:
    op, provider, tokens = OPS[retailer]
    lines = await run(op, provider, {**tokens, "locale": "br"}, locale="br")
    assert lines == [{"type": "error", "code": "bad_request", "message": "unsupported locale", "retryable": False}]


@pytest.mark.parametrize("retailer", ["audible", "kindle"])
async def test_amazon_tokens_for_another_locale_are_invalid(retailer: str) -> None:
    op, provider, tokens = OPS[retailer]
    lines = await run(op, provider, tokens, locale="uk")
    assert lines == [{"type": "error", "code": "bad_request", "message": "invalid tokens", "retryable": False}]


@respx.mock
async def test_kobo_refresh_on_401_emits_tokens_first() -> None:
    refresh = respx.post(KOBO_REFRESH_URL).respond(
        200, json={"TokenType": "Bearer", "AccessToken": "FAKE-KOBO-NEW", "RefreshToken": "FAKE-KOBO-ROTATED"}
    )
    sync = respx.get(KOBO_URL).mock(side_effect=[httpx.Response(401), httpx.Response(200, json=page("kobo", 1))])
    lines = await run("kobo.library", "kobo", KOBO)
    assert types(lines)[0] == "tokens"
    assert types(lines).index("tokens") < types(lines).index("item")
    assert lines[0]["provider"] == "kobo"
    assert lines[0]["tokens"]["accessToken"] == "FAKE-KOBO-NEW"
    assert lines[0]["tokens"]["refreshToken"] == "FAKE-KOBO-ROTATED"
    assert lines[0]["tokens"]["deviceId"] == KOBO["deviceId"]
    assert refresh.call_count == 1
    assert sync.calls[1].request.headers["authorization"] == "Bearer FAKE-KOBO-NEW"
    assert len(titles(lines)) == 3
    assert types(lines)[-1] == "done"


@respx.mock
async def test_kobo_second_401_is_auth_expired() -> None:
    refresh = respx.post(KOBO_REFRESH_URL).respond(
        200, json={"TokenType": "Bearer", "AccessToken": "FAKE-KOBO-NEW", "RefreshToken": "FAKE-KOBO-ROTATED"}
    )
    respx.get(KOBO_URL).respond(401)
    lines = await run("kobo.library", "kobo", KOBO)
    assert types(lines) == ["tokens", "error"]
    assert lines[-1] == {"type": "error", "code": "auth_expired", "message": "Kobo session expired", "retryable": False}
    assert refresh.call_count == 1


@respx.mock
async def test_kindle_backoff_on_429() -> None:
    route = respx.get(KINDLE_URL).mock(side_effect=[httpx.Response(429), httpx.Response(200, json=page("kindle", 2))])
    time = FakeTime()
    lines = await run("kindle.library", "amazon", AMAZON, time=time)
    assert time.sleeps == [1.0]
    assert route.call_count == 2
    assert len(titles(lines)) == 3
    assert types(lines)[-1] == "done"


@respx.mock
async def test_kindle_gives_up_after_4_throttled_attempts() -> None:
    route = respx.get(KINDLE_URL).respond(503, text="automated access SENTINEL")
    time = FakeTime()
    lines = await run("kindle.library", "amazon", AMAZON, time=time)
    assert route.call_count == 4
    assert time.sleeps == [1.0, 2.0, 4.0]
    assert lines[-1]["type"] == "error"
    assert (lines[-1]["code"], lines[-1]["retryable"]) == ("upstream_error", True)
    assert "SENTINEL" not in json.dumps(lines)


@respx.mock
async def test_yield_near_budget() -> None:
    time = FakeTime()
    first = page("chirp", 1)
    requested: list[int] = []

    def side_effect(request: httpx.Request) -> httpx.Response:
        requested.append(json.loads(request.content)["variables"]["page"])
        time.now = 290.0  # 10 s of the 300 s budget left once page 1 is back: under the 15 s margin
        return httpx.Response(200, json=first)

    respx.post(CHIRP_URL).mock(side_effect=side_effect)
    lines = await run("chirp.library", "chirp", CHIRP, time=time)
    assert types(lines) == ["item"] * 3 + ["progress", "checkpoint", "done"]
    assert lines[-1] == {"type": "done", "state": {"more": True}}
    assert decode_cursor(checkpoints(lines)[0])["page"] == 2
    assert requested == [1]


# --- registry -------------------------------------------------------------------------------------------------------


def test_hosts() -> None:
    assert lookup("audible.library", 1).hosts("uk") == frozenset({"api.audible.co.uk", "api.amazon.co.uk"})
    assert lookup("kindle.library", 1).hosts("jp") == frozenset({"read.amazon.co.jp", "api.amazon.co.jp"})
    assert lookup("audible.library", 1).hosts("br") == frozenset()
    assert lookup("kindle.library", 1).hosts("br") == frozenset()
    assert lookup("chirp.library", 1).hosts("us") == frozenset({"api.chirpbooks.com"})
    assert lookup("librofm.library", 1).hosts("us") == frozenset({"libro.fm"})
    assert lookup("kobo.library", 1).hosts("us") == frozenset({"storeapi.kobo.com"})


@pytest.mark.parametrize("retailer", RETAILERS)
async def test_args_must_be_empty(retailer: str) -> None:
    op, provider, tokens = OPS[retailer]
    async with app_client() as client:
        resp = await client.post(
            "/v1/op", json=op_body(op, args={"unexpectedArg": 1}, tokens={provider: tokens}), headers=SESSION
        )
    assert ndjson(resp)[0]["code"] == "bad_request"


# --- fix round 1 ----------------------------------------------------------------------------------------------------


@respx.mock
async def test_kobo_resumes_from_cursor_with_long_sync_token() -> None:
    long_token = "T" * 4096
    second = kobo_page_2()

    def side_effect(request: httpx.Request) -> httpx.Response:
        token = request.headers["x-kobo-synctoken"]
        if token == "":
            return httpx.Response(
                200, json=page("kobo", 1), headers={"x-kobo-sync": "continue", "x-kobo-synctoken": long_token}
            )
        assert token == long_token
        return httpx.Response(200, json=second, headers={"x-kobo-synctoken": "PAGE-TOKEN-2"})

    respx.get(KOBO_URL).mock(side_effect=side_effect)
    cursor = checkpoints(await run("kobo.library", "kobo", KOBO))[0]
    assert len(cursor) > 4096
    lines = await run("kobo.library", "kobo", KOBO, cursor=cursor)
    assert titles(lines) == ["Page2 Title 1", "Page2 Title 2", "Page2 Title 3"]
    assert lines[-1] == {"type": "done", "state": {"syncToken": "PAGE-TOKEN-2", "incremental": False}}


@respx.mock
async def test_cursor_too_long_to_resume_is_never_emitted() -> None:
    respx.get(KOBO_URL).respond(
        200, json=page("kobo", 1), headers={"x-kobo-sync": "continue", "x-kobo-synctoken": "T" * 13_000}
    )
    lines = await run("kobo.library", "kobo", KOBO)
    assert "checkpoint" not in types(lines)
    assert lines[-1] == {"type": "error", "code": "upstream_error", "message": "internal error", "retryable": False}


async def test_cursor_over_the_cap_is_bad_request() -> None:
    cursor = encode_cursor({"op": "kobo.library", "token": "T" * 13_000, "done": 0})
    assert len(cursor) > 16_384
    lines = await run("kobo.library", "kobo", KOBO, cursor=cursor)
    assert lines == [{"type": "error", "code": "bad_request", "message": "invalid cursor", "retryable": False}]


@respx.mock
async def test_kindle_backoff_stops_instead_of_sleeping_past_the_budget() -> None:
    time = FakeTime()

    def side_effect(request: httpx.Request) -> httpx.Response:
        time.now = 299.5  # the 1 s backoff would end after the 300 s budget
        return httpx.Response(503)

    route = respx.get(KINDLE_URL).mock(side_effect=side_effect)
    lines = await run("kindle.library", "amazon", AMAZON, time=time)
    assert route.call_count == 1
    assert time.sleeps == []
    # Lane rule M3: out of budget ends with done + more (resume from the last checkpoint), not an error.
    assert lines[-1] == {"type": "done", "retryAfterMs": 1000, "state": {"more": True}}


def test_digits_only_keeps_isbn10_check_x() -> None:
    assert digits_only("080442957X") == "080442957X"
    assert digits_only("0-8044-2957-x") == "080442957X"
    assert digits_only("X") is None


def test_isbn13_converts_isbn10() -> None:
    assert isbn13("123456789X") == "9781234567897"
    assert isbn13("0804429570") == "9780804429573"
    assert isbn13("080442957X") == "9780804429573"  # the ISBN-10 check character is replaced, not kept
    assert isbn13("9781234567897") == "9781234567897"
    assert isbn13("9798000000002") == "9798000000002"


async def test_stream_pages_out_of_budget_ends_more_after_the_last_checkpoint() -> None:
    from dogear_proxy.http_client import HttpClient
    from dogear_proxy.ops.common import decode_cursor, stream_pages
    from dogear_proxy.retailers import LibraryPage
    from dogear_proxy.schemas import LibraryItem
    from dogear_proxy.stream import CheckpointLine, OpContext, OutOfBudget, StreamLine

    emitted: list[StreamLine] = []

    async def emit(line: StreamLine) -> None:
        emitted.append(line)

    item = LibraryItem(
        retailer="chirp",
        format="audiobook",
        title="T",
        authors="A",
        ebook_asin=None,
        audiobook_isbn=None,
        image_url=None,
    )

    async def fetch(page: int) -> LibraryPage[int]:
        if page == 2:
            raise OutOfBudget
        return LibraryPage(items=[item], next=page + 1, more=True)

    ctx = OpContext(locale="us", http=HttpClient(frozenset()), emit=emit, deadline=1e9)
    done = await stream_pages(ctx, "chirp.library", (1, 0), fetch)
    assert done.state == {"more": True}
    assert isinstance(emitted[-1], CheckpointLine)
    assert decode_cursor(emitted[-1].cursor, "chirp.library", "page") == (2, 1, {})


@respx.mock
@pytest.mark.parametrize("retailer", RETAILERS)
async def test_library_done_state_is_a_done_state(retailer: str) -> None:
    """Every library op ends with a typed `DoneState` that says whether the read was incremental."""
    from dogear_proxy.contracts import DoneState

    op, provider, tokens = OPS[retailer]
    SETUPS[retailer]()
    state = (await run(op, provider, tokens))[-1]["state"]
    aliases = {field.alias for field in DoneState.model_fields.values()}
    assert set(state) <= aliases
    assert DoneState.model_validate(state).incremental is False


# --- throttling on the paged Amazon reads ----------------------------------------------------------------------------


@respx.mock
async def test_kindle_library_checkpoint_carries_the_pace() -> None:
    respx.get(KINDLE_URL).mock(
        side_effect=[
            httpx.Response(429),
            httpx.Response(200, json=page("kindle", 1)),
            httpx.Response(200, json=page("kindle", 2)),
        ]
    )
    lines = await run("kindle.library", "amazon", AMAZON, time=FakeTime())
    assert decode_cursor(checkpoints(lines)[0])["state"] == {"paceMs": 900}
    assert lines[-1]["retryAfterMs"] == 810


@respx.mock
async def test_kindle_library_continuation_keeps_the_pace() -> None:
    respx.get(KINDLE_URL).respond(200, json=page("kindle", 2))
    cursor = encode_cursor({"op": "kindle.library", "token": ":TOKEN", "done": 3, "state": {"paceMs": 4000}})
    lines = await run("kindle.library", "amazon", AMAZON, cursor=cursor, time=FakeTime())
    assert lines[-1]["type"] == "done"
    assert lines[-1]["retryAfterMs"] == 3600  # seeded at 4 s, eased back once


@respx.mock
@pytest.mark.parametrize(
    ("url", "op", "body"),
    [
        (AUDIBLE_URL, "audible.library", lambda: page("audible", 1)),
        (
            "https://api.audible.com/1.0/wishlist",
            "audible.wishlist",
            lambda: json.loads((FIXTURES / "audible" / "wishlist_page_1.json").read_text()),
        ),
    ],
)
async def test_audible_reads_back_off_on_throttling(url: str, op: str, body: Any) -> None:
    route = respx.get(url).mock(
        side_effect=[httpx.Response(429), httpx.Response(503), httpx.Response(200, json=body())]
    )
    time = FakeTime()
    lines = await run(op, "amazon", AMAZON, time=time)
    assert route.call_count == 3
    assert time.sleeps == [1.0, 2.0]
    assert lines[-1]["type"] == "done"
    assert lines[-1]["retryAfterMs"] == 1800


@respx.mock
@pytest.mark.parametrize(
    ("url", "op"), [(AUDIBLE_URL, "audible.library"), ("https://api.audible.com/1.0/wishlist", "audible.wishlist")]
)
async def test_audible_reads_fail_after_4_throttled_attempts(url: str, op: str) -> None:
    route = respx.get(url).respond(429, text="SENTINEL")
    time = FakeTime()
    lines = await run(op, "amazon", AMAZON, time=time)
    assert route.call_count == 4
    assert time.sleeps == [1.0, 2.0, 4.0]
    assert lines[-1] == {"type": "error", "code": "upstream_error", "message": "Amazon is throttling requests",
                         "retryable": True}  # fmt: skip
    assert "SENTINEL" not in json.dumps(lines)


# --- what counts as owned: parity with the source app -------------------------------------------------------------
# The source app (tbr_deal_finder/retailer/{kindle,audible,kobo}.py `get_library`) counts every library entry as
# owned, whatever its origin: Kindle Unlimited and Prime borrows, Audible Plus titles added to the library, and Kobo
# previews or free entitlements. The proxy reports them the same way (the deals for such books are hidden, as in the
# source); only Kobo's removed (returned) entitlements are not owned (`done.state.removed`).


@respx.mock
async def test_kindle_library_reports_borrows_as_owned_like_the_source() -> None:
    body = copy.deepcopy(page("kindle", 2))
    origins = ["KINDLE_UNLIMITED", "PRIME", "PURCHASE"]
    for raw, origin in zip(body["itemsList"], origins, strict=False):
        raw["originType"] = origin
    respx.get(KINDLE_URL).respond(200, json=body)
    lines = await run("kindle.library", "amazon", AMAZON)
    assert titles(lines) == [raw["title"] for raw in body["itemsList"]]


@respx.mock
async def test_audible_library_reports_plus_catalog_titles_as_owned_like_the_source() -> None:
    body = copy.deepcopy(page("audible", 1))
    for raw in body["items"]:
        raw["is_ayce"] = True
        raw["origin_type"] = "AudibleDiscovery"
    respx.get(AUDIBLE_URL).respond(200, json=body)
    lines = await run("audible.library", "amazon", AMAZON)
    assert titles(lines) == [raw["title"] for raw in body["items"]]


@respx.mock
async def test_kobo_library_reports_previews_as_owned_like_the_source() -> None:
    body = copy.deepcopy(page("kobo", 1))
    for entry in body:
        entitlement = entry.get("NewEntitlement") or entry.get("ChangedEntitlement")
        for part in entitlement.values():
            if isinstance(part, dict) and "Accessibility" in part:
                part["Accessibility"] = "Preview"
                part["OriginCategory"] = "Free"
    respx.get(KOBO_URL).respond(200, json=body, headers={"x-kobo-synctoken": "T"})
    lines = await run("kobo.library", "kobo", KOBO)
    assert len(titles(lines)) == 3
