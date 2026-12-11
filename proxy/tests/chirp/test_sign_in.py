import json
import logging

import httpx
import pytest
import respx
from conftest import GOOD_SESSION, app_client, ndjson, op_body

from dogear_proxy.ops.auth_ops import ChirpSignInArgs
from dogear_proxy.ops.registry import lookup
from dogear_proxy.retailers.chirp import CHIRP_UA

SESSION = {"x-dogear-session": GOOD_SESSION}
URL = "https://api.chirpbooks.com/api/graphql"
PASSWORD = "hunter2-SENTINEL-pw"
ARGS = {"email": "reader@example.com", "password": PASSWORD}
OK = {"data": {"signIn": {"user": {"id": "1", "token": "FAKE-CHIRP-JWT", "webToken": "w", "email": "e"}}}}


def test_args_repr_hides_password() -> None:
    args = ChirpSignInArgs.model_validate(ARGS)
    assert PASSWORD not in repr(args)
    assert PASSWORD not in str(args)


def test_hosts() -> None:
    assert lookup("chirp.signIn", 1).hosts("us") == frozenset({"api.chirpbooks.com"})


@respx.mock
async def test_sign_in_success(caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.DEBUG)
    route = respx.post(URL).respond(200, json=OK)
    async with app_client() as client:
        resp = await client.post("/v1/op", json=op_body("chirp.signIn", args=ARGS), headers=SESSION)
    lines = ndjson(resp)
    assert lines == [
        {"type": "tokens", "provider": "chirp", "tokens": {"token": "FAKE-CHIRP-JWT"}},
        {"type": "done"},
    ]
    sent = route.calls.last.request
    assert sent.headers["user-agent"] == CHIRP_UA == "ChirpBooks/5.20.2 (Android)"
    assert json.loads(sent.content)["variables"] == {"email": "reader@example.com", "password": PASSWORD}
    assert PASSWORD not in caplog.text
    assert PASSWORD not in resp.text
    assert "FAKE-CHIRP-JWT" not in caplog.text


@respx.mock
@pytest.mark.parametrize("code", ["token_invalid", "unauthorized"])
async def test_graphql_auth_error_at_200(code: str, caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.DEBUG)
    respx.post(URL).respond(200, json={"errors": [{"code": code, "message": "SENTINEL-BODY"}]})
    async with app_client() as client:
        resp = await client.post("/v1/op", json=op_body("chirp.signIn", args=ARGS), headers=SESSION)
    assert ndjson(resp) == [
        {"type": "error", "code": "auth_expired", "message": "Chirp sign-in failed", "retryable": False}
    ]
    assert PASSWORD not in caplog.text
    assert "SENTINEL-BODY" not in resp.text + caplog.text


@respx.mock
async def test_unlisted_error_without_token_is_auth_expired() -> None:
    respx.post(URL).respond(200, json={"data": {"signIn": None}, "errors": [{"code": "bad_credentials"}]})
    async with app_client() as client:
        resp = await client.post("/v1/op", json=op_body("chirp.signIn", args=ARGS), headers=SESSION)
    assert ndjson(resp)[0]["code"] == "auth_expired"


@respx.mock
@pytest.mark.parametrize(
    ("status", "code", "retryable"),
    [(401, "auth_expired", False), (429, "upstream_error", True), (503, "upstream_error", True)],
)
async def test_http_statuses(status: int, code: str, retryable: bool) -> None:
    respx.post(URL).respond(status, text="SENTINEL-BODY")
    async with app_client() as client:
        resp = await client.post("/v1/op", json=op_body("chirp.signIn", args=ARGS), headers=SESSION)
    line = ndjson(resp)[0]
    assert (line["code"], line["retryable"]) == (code, retryable)
    assert "SENTINEL-BODY" not in resp.text


@respx.mock
@pytest.mark.parametrize("body", ["not json", "[1]", "{}"])
async def test_unparseable_is_non_retryable(body: str) -> None:
    respx.post(URL).respond(200, text=body)
    async with app_client() as client:
        resp = await client.post("/v1/op", json=op_body("chirp.signIn", args=ARGS), headers=SESSION)
    line = ndjson(resp)[0]
    assert (line["code"], line["retryable"]) == ("upstream_error", False)


@respx.mock
async def test_network_error_is_retryable() -> None:
    respx.post(URL).mock(side_effect=httpx.ConnectError("boom"))
    async with app_client() as client:
        resp = await client.post("/v1/op", json=op_body("chirp.signIn", args=ARGS), headers=SESSION)
    line = ndjson(resp)[0]
    assert (line["code"], line["retryable"]) == ("upstream_error", True)


async def test_bad_args_do_not_echo_password() -> None:
    async with app_client() as client:
        resp = await client.post(
            "/v1/op", json=op_body("chirp.signIn", args={"email": "", "password": PASSWORD}), headers=SESSION
        )
    assert ndjson(resp)[0]["code"] == "bad_request"
    assert PASSWORD not in resp.text
