from collections.abc import AsyncIterator

import httpx
import pytest
import respx

from dogear_proxy.http_client import DisallowedRequest, HttpClient

HOSTS = frozenset({"api.audible.com", "www.amazon.com"})


@pytest.fixture
async def client() -> AsyncIterator[HttpClient]:
    c = HttpClient(HOSTS)
    yield c
    await c.aclose()


@pytest.mark.respx(assert_all_called=False)
async def test_rejects_http_scheme(client: HttpClient, respx_mock: respx.MockRouter) -> None:
    route = respx_mock.get("http://api.audible.com/x").mock(return_value=httpx.Response(200))
    with pytest.raises(DisallowedRequest):
        await client.request("GET", "http://api.audible.com/x")
    assert not route.called


@pytest.mark.respx(assert_all_called=False)
async def test_rejects_unlisted_host(client: HttpClient, respx_mock: respx.MockRouter) -> None:
    route = respx_mock.get("https://evil.example/x").mock(return_value=httpx.Response(200))
    with pytest.raises(DisallowedRequest):
        await client.request("GET", "https://evil.example/x")
    assert not route.called


@pytest.mark.respx(assert_all_called=False)
async def test_rejects_listed_host_on_other_port_or_with_userinfo(
    client: HttpClient, respx_mock: respx.MockRouter
) -> None:
    route = respx_mock.route().mock(return_value=httpx.Response(200))
    for url in ("https://api.audible.com:8443/x", "https://user:pw@api.audible.com/x", "https://sub.api.audible.com/x"):
        with pytest.raises(DisallowedRequest):
            await client.request("GET", url)
    assert not route.called


async def test_allows_listed_host(client: HttpClient, respx_mock: respx.MockRouter) -> None:
    route = respx_mock.post("https://api.audible.com/1.0/library").mock(
        return_value=httpx.Response(200, json={"ok": 1})
    )
    resp = await client.request("POST", "https://API.audible.com/1.0/library", params={"page": 1}, json={"a": 1})
    assert resp.status_code == 200
    assert resp.json() == {"ok": 1}
    assert route.calls.last.request.url.params["page"] == "1"


@pytest.mark.respx(assert_all_called=False)
async def test_no_redirect_to_unlisted_host(client: HttpClient, respx_mock: respx.MockRouter) -> None:
    respx_mock.get("https://www.amazon.com/start").mock(
        return_value=httpx.Response(302, headers={"location": "https://evil.example/steal"})
    )
    evil = respx_mock.get("https://evil.example/steal").mock(return_value=httpx.Response(200))
    with pytest.raises(DisallowedRequest):
        await client.request("GET", "https://www.amazon.com/start")
    assert not evil.called


@pytest.mark.respx(assert_all_called=False)
async def test_no_redirect_downgrade_to_http(client: HttpClient, respx_mock: respx.MockRouter) -> None:
    respx_mock.get("https://www.amazon.com/start").mock(
        return_value=httpx.Response(302, headers={"location": "http://www.amazon.com/plain"})
    )
    plain = respx_mock.get("http://www.amazon.com/plain").mock(return_value=httpx.Response(200))
    with pytest.raises(DisallowedRequest):
        await client.request("GET", "https://www.amazon.com/start")
    assert not plain.called


async def test_follows_redirect_to_listed_host(client: HttpClient, respx_mock: respx.MockRouter) -> None:
    respx_mock.get("https://www.amazon.com/start").mock(
        return_value=httpx.Response(302, headers={"location": "https://api.audible.com/end"})
    )
    respx_mock.get("https://api.audible.com/end").mock(return_value=httpx.Response(200, text="done"))
    resp = await client.request("GET", "https://www.amazon.com/start")
    assert resp.status_code == 200
    assert resp.text == "done"


async def test_at_most_five_redirects(client: HttpClient, respx_mock: respx.MockRouter) -> None:
    loop = respx_mock.get("https://www.amazon.com/loop").mock(
        return_value=httpx.Response(302, headers={"location": "https://www.amazon.com/loop"})
    )
    with pytest.raises(httpx.TooManyRedirects):
        await client.request("GET", "https://www.amazon.com/loop")
    assert loop.call_count == 6  # the original request plus 5 followed redirects
