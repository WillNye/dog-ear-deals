import httpx
import respx

from dogear_proxy.http_client import HttpClient
from dogear_proxy.turnstile import SITEVERIFY_URL, verify_turnstile

HOSTS = frozenset({"willnye.github.io", "localhost"})


async def _verify(remote_ip: str | None = "1.2.3.4") -> bool:
    http = HttpClient(frozenset({"challenges.cloudflare.com"}))
    try:
        return await verify_turnstile("tok", secret="sek", remote_ip=remote_ip, http=http, allowed_hostnames=HOSTS)
    finally:
        await http.aclose()


@respx.mock
async def test_success_and_hostname_ok() -> None:
    route = respx.post(SITEVERIFY_URL).mock(
        return_value=httpx.Response(200, json={"success": True, "hostname": "willnye.github.io"})
    )
    assert await _verify()
    body = route.calls.last.request.content.decode()
    assert "secret=sek" in body and "response=tok" in body and "remoteip=1.2.3.4" in body


@respx.mock
async def test_no_remote_ip_omitted() -> None:
    route = respx.post(SITEVERIFY_URL).mock(
        return_value=httpx.Response(200, json={"success": True, "hostname": "localhost"})
    )
    assert await _verify(None)
    assert "remoteip" not in route.calls.last.request.content.decode()


@respx.mock
async def test_wrong_hostname_rejected() -> None:
    respx.post(SITEVERIFY_URL).mock(return_value=httpx.Response(200, json={"success": True, "hostname": "evil.test"}))
    assert not await _verify()


@respx.mock
async def test_failure_rejected() -> None:
    respx.post(SITEVERIFY_URL).mock(return_value=httpx.Response(200, json={"success": False, "hostname": "localhost"}))
    assert not await _verify()


@respx.mock
async def test_non_json_and_error_status_rejected() -> None:
    respx.post(SITEVERIFY_URL).mock(return_value=httpx.Response(200, text="nope"))
    assert not await _verify()
    respx.post(SITEVERIFY_URL).mock(return_value=httpx.Response(500, json={"success": True, "hostname": "localhost"}))
    assert not await _verify()


@respx.mock
async def test_network_error_rejected() -> None:
    respx.post(SITEVERIFY_URL).mock(side_effect=httpx.ConnectError("boom"))
    assert not await _verify()
