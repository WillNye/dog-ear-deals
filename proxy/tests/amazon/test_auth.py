import json
from datetime import datetime
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs

import httpx
import pytest
import respx

from dogear_proxy.http_client import HttpClient
from dogear_proxy.retailers.amazon.auth import deregister, ensure_fresh, register, sign_request
from dogear_proxy.retailers.amazon.locales import AMAZON_LOCALES
from dogear_proxy.schemas import AmazonTokens
from dogear_proxy.stream import OpError

FIXTURES = Path(__file__).parent.parent / "fixtures"
GOLDEN = json.loads((FIXTURES / "golden/amazon_signature.json").read_text())
REGISTER_RESPONSE = json.loads((FIXTURES / "amazon/register_response.json").read_text())
SERIAL = "0123456789ABCDEF0123456789ABCDEF"
NOW_MS = 1_800_000_000_000


def make_tokens(expires_ms: int) -> AmazonTokens:
    return AmazonTokens(
        locale="us",
        adp_token="FAKE-ADP-TOKEN",
        device_private_key="FAKE-KEY",
        access_token="Atna|OLD",
        access_token_expires_ms=expires_ms,
        refresh_token="Atnr|FAKE-REFRESH",
        website_cookies={},
        store_authentication_cookie=None,
        device_serial=SERIAL,
    )


def http() -> HttpClient:
    return HttpClient(frozenset({"api.amazon.com"}))


def test_signature_matches_golden() -> None:
    now = datetime.fromisoformat(GOLDEN["date"].removesuffix("Z"))
    headers = sign_request(
        GOLDEN["method"], GOLDEN["path"], GOLDEN["body"], GOLDEN["adp_token"], GOLDEN["key_pem"], now
    )
    assert headers == GOLDEN["headers"]


def test_locales_match_inventory() -> None:
    us, uk, jp = AMAZON_LOCALES["us"], AMAZON_LOCALES["uk"], AMAZON_LOCALES["jp"]
    assert (us.country_code, us.domain, us.marketplace_id) == ("us", "com", "AF2M0KC94RCEA")
    assert (uk.country_code, uk.domain, uk.marketplace_id) == ("uk", "co.uk", "A2I9A3Q2GNFNGQ")
    assert (jp.country_code, jp.domain, jp.marketplace_id) == ("jp", "co.jp", "A1QAP3MOU4173J")
    assert "br" not in AMAZON_LOCALES
    assert len(AMAZON_LOCALES) == 10


@respx.mock
async def test_register_parses_response() -> None:
    route = respx.post("https://api.amazon.com/auth/register").respond(200, json=REGISTER_RESPONSE)
    tokens = await register(
        http(), code="CODE", code_verifier="VERIFIER", domain="com", serial=SERIAL, clock=lambda: 1000.0
    )
    assert tokens.locale == "us"
    assert tokens.adp_token == "FAKE-ADP-TOKEN"
    assert tokens.device_private_key == "FAKE-DEVICE-PRIVATE-KEY"
    assert tokens.access_token == "Atna|FAKE-ACCESS-TOKEN"
    assert tokens.refresh_token == "Atnr|FAKE-REFRESH-TOKEN"
    assert tokens.access_token_expires_ms == 1_000_000 + 3_600_000
    assert tokens.website_cookies == {"session-id": "FAKE-SESSION-ID", "ubid-main": "FAKE-UBID"}
    assert tokens.store_authentication_cookie == {"cookie": "FAKE-STORE-COOKIE"}
    assert tokens.device_serial == SERIAL
    assert tokens.device_name == "FAKE-DEVICE-NAME"
    body: dict[str, Any] = json.loads(route.calls.last.request.content)
    assert "requested_token_type" in body
    assert body["registration_data"]["device_serial"] == SERIAL
    assert body["auth_data"]["code_verifier"] == "VERIFIER"
    assert body["auth_data"]["client_id"] == (SERIAL.encode() + b"#A2CZJZGLK2JJVM").hex()


@respx.mock
@pytest.mark.parametrize(
    ("status", "code", "retryable"),
    [
        (400, "auth_expired", False),
        (403, "auth_expired", False),
        (429, "upstream_error", True),
        (503, "upstream_error", True),
    ],
)
async def test_register_failure_maps(status: int, code: str, retryable: bool) -> None:
    respx.post("https://api.amazon.com/auth/register").respond(status, json={"secret": "SENTINEL-BODY"})
    with pytest.raises(OpError) as err:
        await register(http(), code="C", code_verifier="V", domain="com", serial=SERIAL)
    assert (err.value.code, err.value.retryable) == (code, retryable)
    assert "SENTINEL" not in err.value.message


async def test_ensure_fresh_skips_when_valid() -> None:
    assert await ensure_fresh(http(), make_tokens(NOW_MS + 300_000), NOW_MS) is None


@respx.mock
async def test_ensure_fresh_refreshes_when_expiring() -> None:
    route = respx.post("https://api.amazon.com/auth/token").respond(
        200, json={"access_token": "Atna|NEW", "expires_in": 3600}
    )
    new = await ensure_fresh(http(), make_tokens(NOW_MS + 299_999), NOW_MS)
    assert new is not None
    assert new.access_token == "Atna|NEW"
    assert new.access_token_expires_ms == NOW_MS + 3_600_000
    assert new.refresh_token == "Atnr|FAKE-REFRESH"
    form = parse_qs(route.calls.last.request.content.decode())
    assert form["source_token_type"] == ["refresh_token"]
    assert form["requested_token_type"] == ["access_token"]
    assert form["app_name"] == ["Audible"]
    assert form["app_version"] == ["3.56.2"]
    assert form["source_token"] == ["Atnr|FAKE-REFRESH"]


@respx.mock
@pytest.mark.parametrize(("status", "code"), [(401, "auth_expired"), (400, "auth_expired"), (500, "upstream_error")])
async def test_refresh_failure_maps(status: int, code: str) -> None:
    respx.post("https://api.amazon.com/auth/token").respond(status, json={"secret": "SENTINEL-BODY"})
    with pytest.raises(OpError) as err:
        await ensure_fresh(http(), make_tokens(0), NOW_MS)
    assert err.value.code == code
    assert "SENTINEL" not in err.value.message


@respx.mock
async def test_refresh_network_error_is_retryable() -> None:
    respx.post("https://api.amazon.com/auth/token").mock(side_effect=httpx.ConnectError("boom"))
    with pytest.raises(OpError) as err:
        await ensure_fresh(http(), make_tokens(0), NOW_MS)
    assert (err.value.code, err.value.retryable) == ("upstream_error", True)


@respx.mock
async def test_deregister_sends_bearer() -> None:
    route = respx.post("https://api.amazon.com/auth/deregister").respond(200, json={})
    await deregister(http(), make_tokens(NOW_MS))
    request = route.calls.last.request
    assert request.headers["authorization"] == "Bearer Atna|OLD"
    assert json.loads(request.content) == {"deregister_all_existing_accounts": False}


@respx.mock
async def test_deregister_unauthorized_is_error_for_caller_to_decide() -> None:
    respx.post("https://api.amazon.com/auth/deregister").respond(401, json={})
    with pytest.raises(OpError) as err:
        await deregister(http(), make_tokens(NOW_MS))
    assert err.value.code == "auth_expired"
