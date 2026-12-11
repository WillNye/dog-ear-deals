import json
import logging

import pytest
import respx
from conftest import GOOD_SESSION, app_client, ndjson, op_body

from dogear_proxy.ops.registry import lookup

FIXTURES = __import__("pathlib").Path(__file__).parent.parent / "fixtures"
REGISTER_TEXT = (FIXTURES / "amazon/register_response.json").read_text()
SESSION = {"x-dogear-session": GOOD_SESSION}
SERIAL = "0123456789ABCDEF0123456789ABCDEF"
ARGS = {"code": "AUTH-CODE", "codeVerifier": "VERIFIER", "serial": SERIAL}
TOKENS = {
    "locale": "us",
    "adpToken": "A",
    "devicePrivateKey": "K",
    "accessToken": "T",
    "accessTokenExpiresMs": 9_999_999_999_999,
    "refreshToken": "R",
    "websiteCookies": {},
    "storeAuthenticationCookie": None,
    "deviceSerial": SERIAL,
}


@respx.mock
async def test_register_streams_tokens_then_done(caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.DEBUG)
    respx.post("https://api.amazon.com/auth/register").respond(200, json=json.loads(REGISTER_TEXT))
    async with app_client() as client:
        resp = await client.post("/v1/op", json=op_body("amazon.register", args=ARGS), headers=SESSION)
    lines = ndjson(resp)
    assert [line["type"] for line in lines] == ["tokens", "done"]
    assert lines[0]["provider"] == "amazon"
    assert lines[0]["tokens"]["adpToken"] == "FAKE-ADP-TOKEN"
    assert lines[0]["tokens"]["locale"] == "us"
    for secret in ("FAKE-ADP-TOKEN", "FAKE-ACCESS-TOKEN", "AUTH-CODE", "VERIFIER"):
        assert secret not in caplog.text


@pytest.mark.parametrize(
    "args",
    [
        {**ARGS, "serial": "abc"},
        {**ARGS, "serial": SERIAL.lower()},
        {**ARGS, "code": ""},
        {"code": "x", "codeVerifier": "v"},
    ],
)
async def test_register_validates_args(args: dict[str, str]) -> None:
    async with app_client() as client:
        resp = await client.post("/v1/op", json=op_body("amazon.register", args=args), headers=SESSION)
    assert ndjson(resp)[0]["code"] == "bad_request"


async def test_unsupported_locale_is_bad_request() -> None:
    body = {**op_body("amazon.register", args=ARGS), "locale": "br"}
    async with app_client() as client:
        resp = await client.post("/v1/op", json=body, headers=SESSION)
    assert ndjson(resp) == [
        {"type": "error", "code": "bad_request", "message": "unsupported locale", "retryable": False}
    ]


def test_hosts_are_narrowed_per_locale() -> None:
    for name in ("amazon.register", "amazon.deregister"):
        assert lookup(name, 1).hosts("uk") == frozenset({"api.amazon.co.uk"})
    assert lookup("amazon.register", 1).hosts("br") == frozenset()


@respx.mock
async def test_register_upstream_rejection_is_auth_expired() -> None:
    respx.post("https://api.amazon.com/auth/register").respond(400, json={"x": "SENTINEL"})
    async with app_client() as client:
        resp = await client.post("/v1/op", json=op_body("amazon.register", args=ARGS), headers=SESSION)
    assert ndjson(resp) == [
        {"type": "error", "code": "auth_expired", "message": "Amazon sign-in failed", "retryable": False}
    ]


@respx.mock
async def test_deregister_done() -> None:
    respx.post("https://api.amazon.com/auth/deregister").respond(200, json={})
    async with app_client() as client:
        resp = await client.post(
            "/v1/op", json=op_body("amazon.deregister", args={}, tokens={"amazon": TOKENS}), headers=SESSION
        )
    assert ndjson(resp) == [{"type": "done"}]


@respx.mock
@pytest.mark.parametrize("status", [401, 403])
async def test_deregister_unauthorized_counts_as_done(status: int) -> None:
    respx.post("https://api.amazon.com/auth/deregister").respond(status, json={})
    async with app_client() as client:
        resp = await client.post(
            "/v1/op", json=op_body("amazon.deregister", args={}, tokens={"amazon": TOKENS}), headers=SESSION
        )
    assert ndjson(resp) == [{"type": "done"}]


async def test_deregister_without_tokens_is_bad_request() -> None:
    async with app_client() as client:
        resp = await client.post("/v1/op", json=op_body("amazon.deregister", args={}), headers=SESSION)
    assert ndjson(resp)[0]["code"] == "bad_request"
