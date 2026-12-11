import json
import logging

import httpx
import pytest
import respx
from conftest import GOOD_SESSION, app_client, ndjson, op_body

from dogear_proxy.ops.auth_ops import LibroSignInArgs
from dogear_proxy.ops.registry import lookup

SESSION = {"x-dogear-session": GOOD_SESSION}
URL = "https://libro.fm/oauth/token"
PASSWORD = "hunter2-SENTINEL-pw"
ARGS = {"username": "reader", "password": PASSWORD}


def test_args_repr_hides_password() -> None:
    args = LibroSignInArgs.model_validate(ARGS)
    assert PASSWORD not in repr(args)
    assert PASSWORD not in str(args)


def test_hosts() -> None:
    assert lookup("librofm.signIn", 1).hosts("us") == frozenset({"libro.fm"})


@respx.mock
async def test_sign_in_success(caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.DEBUG)
    route = respx.post(URL).respond(200, json={"access_token": "FAKE-LIBRO-TOKEN", "token_type": "Bearer"})
    async with app_client() as client:
        resp = await client.post("/v1/op", json=op_body("librofm.signIn", args=ARGS), headers=SESSION)
    assert ndjson(resp) == [
        {"type": "tokens", "provider": "librofm", "tokens": {"accessToken": "FAKE-LIBRO-TOKEN"}},
        {"type": "done"},
    ]
    sent = route.calls.last.request
    assert json.loads(sent.content) == {"grant_type": "password", "username": "reader", "password": PASSWORD}
    assert sent.headers["user-agent"] == "okhttp/3.14.9"
    assert sent.headers["x-librofm-appver"] == "7.6.1"
    assert PASSWORD not in caplog.text + resp.text
    assert "FAKE-LIBRO-TOKEN" not in caplog.text


@respx.mock
@pytest.mark.parametrize(
    ("status", "code", "retryable"),
    [
        (400, "auth_expired", False),
        (401, "auth_expired", False),
        (429, "upstream_error", True),
        (500, "upstream_error", True),
    ],
)
async def test_http_statuses(status: int, code: str, retryable: bool, caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.DEBUG)
    respx.post(URL).respond(status, text="SENTINEL-BODY")
    async with app_client() as client:
        resp = await client.post("/v1/op", json=op_body("librofm.signIn", args=ARGS), headers=SESSION)
    line = ndjson(resp)[0]
    assert (line["code"], line["retryable"]) == (code, retryable)
    if code == "auth_expired":
        assert line["message"] == "Libro.fm sign-in failed"
    assert "SENTINEL-BODY" not in resp.text + caplog.text
    assert PASSWORD not in caplog.text + resp.text


@respx.mock
@pytest.mark.parametrize("body", ["nope", "{}", "[]"])
async def test_unparseable_is_non_retryable(body: str) -> None:
    respx.post(URL).respond(200, text=body)
    async with app_client() as client:
        resp = await client.post("/v1/op", json=op_body("librofm.signIn", args=ARGS), headers=SESSION)
    line = ndjson(resp)[0]
    assert (line["code"], line["retryable"]) == ("upstream_error", False)


@respx.mock
async def test_network_error_is_retryable() -> None:
    respx.post(URL).mock(side_effect=httpx.ConnectError("boom"))
    async with app_client() as client:
        resp = await client.post("/v1/op", json=op_body("librofm.signIn", args=ARGS), headers=SESSION)
    line = ndjson(resp)[0]
    assert (line["code"], line["retryable"]) == ("upstream_error", True)
