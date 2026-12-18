import json
import logging
import re
from pathlib import Path
from urllib.parse import parse_qs

import httpx
import pytest
import respx
from conftest import GOOD_SESSION, app_client, ndjson, op_body

from dogear_proxy.http_client import HttpClient
from dogear_proxy.ops.registry import lookup
from dogear_proxy.retailers.kobo import KOBO_HOSTS, PLATFORM_ID, is_allowed_poll_url, refresh_access_token
from dogear_proxy.schemas import KoboTokens

SESSION = {"x-dogear-session": GOOD_SESSION}
HTML = (Path(__file__).parent.parent / "fixtures/kobo/activate.html").read_text()
LEGACY_HTML = (Path(__file__).parent.parent / "fixtures/kobo/activate_legacy.html").read_text()
ACTIVATE = "https://auth.kobobooks.com/ActivateOnWeb"
LEGACY_POLL = "https://auth.kobobooks.com/ActivateOnWeb/CheckStatus?opId=FAKE-OP&sig=fakesig"
POLL = "https://auth.kobobooks.com/us/en/activateonweb/poll?workflowId=00000000-0000-4000-8000-000000000000"
DEVICE = "0123456789abcdef" * 4
SERIAL = "fedcba9876543210" * 2
POLL_ARGS = {"pollUrl": POLL, "deviceId": DEVICE, "serialNumber": SERIAL}
DEVICE_URL = "https://storeapi.kobo.com/v1/auth/device"
COMPLETE = {
    "Status": "Complete",
    "RedirectUrl": "https://www.kobo.com/done?userKey=UK-1&userId=UID-1&email=fake%40example.com",
}
AUTH_OK = {"TokenType": "Bearer", "AccessToken": "FAKE-ACCESS", "RefreshToken": "FAKE-REFRESH", "UserKey": "UK-2"}


def test_hosts() -> None:
    assert KOBO_HOSTS == frozenset({"auth.kobobooks.com", "storeapi.kobo.com"})
    for name in ("kobo.activateStart", "kobo.activatePoll"):
        assert lookup(name, 1).hosts("us") == KOBO_HOSTS


@respx.mock
async def test_activate_start_parses_page_and_generates_identity() -> None:
    route = respx.get(ACTIVATE).respond(200, text=HTML)
    async with app_client() as client:
        resp = await client.post("/v1/op", json=op_body("kobo.activateStart", args={}), headers=SESSION)
    lines = ndjson(resp)
    assert [line["type"] for line in lines] == ["item", "done"]
    data = lines[0]["data"]
    assert data["pollUrl"] == POLL
    assert data["activationUrl"] == "https://auth.kobobooks.example/activate?x=1&code=123456"
    assert data["code"] == "123456"
    assert re.fullmatch(r"[0-9a-f]{64}", data["deviceId"])
    assert re.fullmatch(r"[0-9a-f]{32}", data["serialNumber"])
    request = route.calls.last.request
    query = parse_qs(request.url.query.decode())
    assert query["pwspid"] == [PLATFORM_ID] == query["pwsdm"]
    assert query["pwsdid"] == [data["deviceId"]]
    assert query["pwspov"] == ["34"]
    assert request.headers["user-agent"].endswith("(Kobo Touch 0373/4.38.23171)")


@respx.mock
async def test_activate_start_reuses_supplied_identity() -> None:
    respx.get(ACTIVATE).respond(200, text=HTML)
    args = {"deviceId": DEVICE, "serialNumber": SERIAL}
    async with app_client() as client:
        resp = await client.post("/v1/op", json=op_body("kobo.activateStart", args=args), headers=SESSION)
    data = ndjson(resp)[0]["data"]
    assert (data["deviceId"], data["serialNumber"]) == (DEVICE, SERIAL)


@respx.mock
@pytest.mark.parametrize(
    ("status", "text", "retryable"), [(200, "<html></html>", False), (503, "x", True), (429, "x", True)]
)
async def test_activate_start_failures(status: int, text: str, retryable: bool) -> None:
    respx.get(ACTIVATE).respond(status, text=text)
    async with app_client() as client:
        resp = await client.post("/v1/op", json=op_body("kobo.activateStart", args={}), headers=SESSION)
    line = ndjson(resp)[0]
    assert (line["code"], line["retryable"]) == ("upstream_error", retryable)


@respx.mock
async def test_poll_pending_then_complete(caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.DEBUG)
    poll = respx.post(POLL.split("?")[0]).mock(
        side_effect=[httpx.Response(200, json={"Status": "Pending"}), httpx.Response(200, json=COMPLETE)]
    )
    device = respx.post(DEVICE_URL).respond(200, json=AUTH_OK)
    async with app_client() as client:
        first = await client.post("/v1/op", json=op_body("kobo.activatePoll", args=POLL_ARGS), headers=SESSION)
        assert ndjson(first) == [{"type": "item", "data": {"status": "pending"}}, {"type": "done"}]
        assert not device.called
        second = await client.post("/v1/op", json=op_body("kobo.activatePoll", args=POLL_ARGS), headers=SESSION)
    lines = ndjson(second)
    assert [line["type"] for line in lines] == ["tokens", "item", "done"]
    assert lines[0]["provider"] == "kobo"
    assert lines[0]["tokens"] == {
        "deviceId": DEVICE,
        "serialNumber": SERIAL,
        "accessToken": "FAKE-ACCESS",
        "refreshToken": "FAKE-REFRESH",
        "userKey": "UK-2",
        "userId": "UID-1",
        "userEmail": "fake@example.com",
    }
    assert lines[1]["data"] == {"status": "complete"}
    assert poll.call_count == 2
    sent = json.loads(device.calls.last.request.content)
    assert sent["PlatformId"] == PLATFORM_ID
    assert sent["UserKey"] == "UK-1"
    assert sent["DeviceId"] == DEVICE
    assert sent["ClientKey"] == "MDAwMDAwMDAtMDAwMC0wMDAwLTAwMDAtMDAwMDAwMDA0MDAw"
    assert "FAKE-ACCESS" not in caplog.text


@respx.mock
@pytest.mark.parametrize(
    "reply",
    [
        httpx.Response(500, text="x"),
        httpx.Response(200, text="not json"),
        httpx.Response(200, json={"Status": "Complete", "RedirectUrl": "https://www.kobo.com/done?userKey=a"}),
    ],
)
async def test_poll_unusable_reply_is_pending(reply: httpx.Response) -> None:
    respx.post(POLL.split("?")[0]).mock(return_value=reply)
    async with app_client() as client:
        resp = await client.post("/v1/op", json=op_body("kobo.activatePoll", args=POLL_ARGS), headers=SESSION)
    assert ndjson(resp)[0] == {"type": "item", "data": {"status": "pending"}}


@respx.mock
@pytest.mark.parametrize(
    ("status", "code", "retryable"),
    [(401, "auth_expired", False), (403, "auth_expired", False), (503, "upstream_error", True)],
)
async def test_device_auth_failures(status: int, code: str, retryable: bool) -> None:
    respx.post(POLL.split("?")[0]).respond(200, json=COMPLETE)
    respx.post(DEVICE_URL).respond(status, text="SENTINEL-BODY")
    async with app_client() as client:
        resp = await client.post("/v1/op", json=op_body("kobo.activatePoll", args=POLL_ARGS), headers=SESSION)
    line = ndjson(resp)[0]
    assert (line["type"], line["code"], line["retryable"]) == ("error", code, retryable)
    if code == "auth_expired":
        assert line["message"] == "Kobo sign-in failed"
    assert "SENTINEL-BODY" not in resp.text


@respx.mock
async def test_device_auth_non_bearer_is_upstream_error() -> None:
    respx.post(POLL.split("?")[0]).respond(200, json=COMPLETE)
    respx.post(DEVICE_URL).respond(200, json={"TokenType": "Other"})
    async with app_client() as client:
        resp = await client.post("/v1/op", json=op_body("kobo.activatePoll", args=POLL_ARGS), headers=SESSION)
    line = ndjson(resp)[0]
    assert (line["code"], line["retryable"]) == ("upstream_error", False)


@respx.mock
@pytest.mark.parametrize(
    "poll_url",
    [
        "https://evil.example/ActivateOnWeb/CheckStatus",
        "https://evil.example/us/en/activateonweb/poll?workflowId=abc",
        "http://auth.kobobooks.com/x",
        "https://auth.kobobooks.com.evil.example/x",
        "https://auth.kobobooks.com@evil.example/x",
        "https://user:pw@auth.kobobooks.com/x",
        "https://auth.kobobooks.com:8443/x",
        "file:///etc/passwd",
        "",
    ],
)
async def test_poll_url_must_be_on_kobo(poll_url: str) -> None:
    anything = respx.route()
    async with app_client() as client:
        resp = await client.post(
            "/v1/op", json=op_body("kobo.activatePoll", args={**POLL_ARGS, "pollUrl": poll_url}), headers=SESSION
        )
    assert ndjson(resp)[0]["code"] == "bad_request"
    assert not anything.called
    assert "evil" not in resp.text


@pytest.mark.parametrize(
    "url",
    [
        POLL,
        "https://auth.kobobooks.com/gb/en-gb/activateonweb/poll?workflowId=abc-123",
        "https://AUTH.kobobooks.com/US/EN/ActivateOnWeb/Poll?workflowId=abc",
        "https://auth.kobobooks.com:443/us/en/activateonweb/poll?workflowId=abc",
    ],
)
def test_is_allowed_poll_url_accepts_the_locale_path(url: str) -> None:
    assert is_allowed_poll_url(url)


@pytest.mark.parametrize(
    "url",
    [
        "https://evil.example/us/en/activateonweb/poll?workflowId=abc",
        "https://auth.kobobooks.com.evil.example/us/en/activateonweb/poll?workflowId=abc",
        "https://storeapi.kobo.com/us/en/activateonweb/poll?workflowId=abc",
        "http://auth.kobobooks.com/us/en/activateonweb/poll?workflowId=abc",
        "https://auth.kobobooks.com/us/en/activateonweb/start?workflowId=abc",
        "https://auth.kobobooks.com/uſ/en/activateonweb/poll?workflowId=abc",
        "https://auth.kobobooks.com/us/\u212a\u212a/activateonweb/poll?workflowId=abc",
        "https://auth.kobobooks.com/\u212a\u212a/en/activateonweb/poll?workflowId=abc",
        "https://auth.kobobooks.com/us/en/activateonweb/poll?workflowId=\u0661\u0662",
        "https://auth.kobobooks.com/us/en/activateonweb/poll/extra?workflowId=abc",
        "https://auth.kobobooks.com/us/en/activateonweb/poll/../../v1/auth/device?workflowId=abc",
        "https://auth.kobobooks.com/us/en/extra/activateonweb/poll?workflowId=abc",
        "https://auth.kobobooks.com/usa/en/activateonweb/poll?workflowId=abc",
        "https://auth.kobobooks.com/us/e/activateonweb/poll?workflowId=abc",
        "https://auth.kobobooks.com/us/en/activateonweb/poll;x=1?workflowId=abc",
        "https://auth.kobobooks.com/us/en/activateonweb/poll",
        "https://auth.kobobooks.com/us/en/activateonweb/poll?workflowId=",
        "https://auth.kobobooks.com/us/en/activateonweb/poll?workflowId=abc&x=1",
        "https://auth.kobobooks.com/us/en/activateonweb/poll?other=abc",
        "https://auth.kobobooks.com/us/en/activateonweb/poll?workflowId=abc#frag",
        "https://user:pw@auth.kobobooks.com/us/en/activateonweb/poll?workflowId=abc",
        "https://user@auth.kobobooks.com/us/en/activateonweb/poll?workflowId=abc",
        "https://auth.kobobooks.com:8443/us/en/activateonweb/poll?workflowId=abc",
        "https://auth.kobobooks.com:80/us/en/activateonweb/poll?workflowId=abc",
    ],
)
def test_is_allowed_poll_url_rejects_lookalikes(url: str) -> None:
    assert not is_allowed_poll_url(url)


def test_is_allowed_poll_url() -> None:
    assert is_allowed_poll_url(LEGACY_POLL)
    assert is_allowed_poll_url("https://auth.kobobooks.com/ActivateOnWeb/CheckStatus")
    assert not is_allowed_poll_url("https://auth.kobobooks.com:99999/x")
    # The poll POST goes only to the activation status path: never another Kobo endpoint.
    assert not is_allowed_poll_url("https://storeapi.kobo.com/ActivateOnWeb/CheckStatus")
    assert not is_allowed_poll_url("https://auth.kobobooks.com/x")
    assert not is_allowed_poll_url("https://auth.kobobooks.com/ActivateOnWeb/CheckStatus/../../v1/auth/device")
    assert not is_allowed_poll_url("https://auth.kobobooks.com/ActivateOnWeb")


@respx.mock
async def test_activate_start_still_reads_the_legacy_page() -> None:
    respx.get(ACTIVATE).respond(200, text=LEGACY_HTML)
    async with app_client() as client:
        resp = await client.post("/v1/op", json=op_body("kobo.activateStart", args={}), headers=SESSION)
    data = ndjson(resp)[0]["data"]
    assert data["pollUrl"] == LEGACY_POLL
    assert data["code"] == "123456"


@respx.mock
async def test_activate_start_with_an_unexpected_poll_endpoint_is_a_changed_page() -> None:
    respx.get(ACTIVATE).respond(200, text=HTML.replace("/us/en/activateonweb/poll?", "/us/en/activateonweb/start?"))
    async with app_client() as client:
        resp = await client.post("/v1/op", json=op_body("kobo.activateStart", args={}), headers=SESSION)
    line = ndjson(resp)[0]
    assert (line["code"], line["message"], line["retryable"]) == (
        "upstream_error",
        "Kobo changed its activation page",
        False,
    )


@pytest.mark.parametrize("args", [{"deviceId": "ABC"}, {"serialNumber": "z" * 32}, {"extra": 1}])
async def test_activate_start_validates_args(args: dict[str, object]) -> None:
    async with app_client() as client:
        resp = await client.post("/v1/op", json=op_body("kobo.activateStart", args=args), headers=SESSION)
    assert ndjson(resp)[0]["code"] == "bad_request"


@respx.mock
async def test_refresh_access_token() -> None:
    tokens = KoboTokens(
        device_id=DEVICE, serial_number=SERIAL, access_token="OLD", refresh_token="R1", user_key="UK", user_id="U"
    )
    route = respx.post("https://storeapi.kobo.com/v1/auth/refresh").respond(
        200, json={"TokenType": "Bearer", "AccessToken": "NEW"}
    )
    http = HttpClient(KOBO_HOSTS)
    refreshed = await refresh_access_token(http, tokens)
    await http.aclose()
    assert (refreshed.access_token, refreshed.refresh_token) == ("NEW", "R1")
    assert route.calls.last.request.headers["authorization"] == "Bearer OLD"
    assert json.loads(route.calls.last.request.content)["RefreshToken"] == "R1"
