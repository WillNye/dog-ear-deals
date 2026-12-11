import dataclasses

from conftest import GOOD_SESSION, SESSION_EXPIRES_MS, SITE_ORIGIN, app_client, fake_deps


async def test_session_issued() -> None:
    async with app_client() as client:
        resp = await client.post("/v1/session", json={"turnstileToken": "t", "extra": 1})
    assert resp.status_code == 200
    assert resp.json() == {"session": GOOD_SESSION, "expiresAt": SESSION_EXPIRES_MS}


async def test_session_rejected_when_turnstile_fails() -> None:
    async with app_client(fake_deps(turnstile_ok=False)) as client:
        resp = await client.post("/v1/session", json={"turnstileToken": "t"})
    assert resp.status_code == 403
    assert resp.json() == {"code": "session_invalid", "message": "verification failed"}


async def test_session_malformed_body() -> None:
    async with app_client() as client:
        resp = await client.post("/v1/session", json={"nope": 1})
    assert resp.status_code == 400
    assert resp.json()["code"] == "bad_request"


async def test_session_passes_remote_ip_from_cloudfront_header() -> None:
    seen: list[str | None] = []

    async def turnstile(token: str, remote_ip: str | None) -> bool:
        seen.append(remote_ip)
        return True

    deps = dataclasses.replace(fake_deps(), turnstile=turnstile)
    async with app_client(deps) as client:
        await client.post(
            "/v1/session", json={"turnstileToken": "t"}, headers={"cloudfront-viewer-address": "1.2.3.4:5555"}
        )
        await client.post(
            "/v1/session", json={"turnstileToken": "t"}, headers={"cloudfront-viewer-address": "2001:db8::1:443"}
        )
        await client.post("/v1/session", json={"turnstileToken": "t"})
    assert seen == ["1.2.3.4", "2001:db8::1", None]


async def test_session_cors_and_disabled_gate() -> None:
    async with app_client(fake_deps(disabled=True)) as client:
        resp = await client.post("/v1/session", json={"turnstileToken": "t"}, headers={"origin": SITE_ORIGIN})
    assert resp.status_code == 503
    assert resp.headers["access-control-allow-origin"] == SITE_ORIGIN


async def test_fx_ok_cacheable() -> None:
    async with app_client() as client:
        resp = await client.get("/v1/fx")
    assert resp.status_code == 200
    assert resp.headers["cache-control"] == "public, max-age=43200"
    assert resp.json() == {"date": "2026-12-11", "perEur": {"EUR": 1.0, "USD": 1.08}}


async def test_fx_upstream_failure_not_cached() -> None:
    async def boom() -> object:
        raise RuntimeError("ecb down SENTINEL")

    deps = dataclasses.replace(fake_deps(), fx_fetcher=boom)  # type: ignore[arg-type]
    async with app_client(deps) as client:
        resp = await client.get("/v1/fx")
    assert resp.status_code == 502
    assert resp.json() == {"code": "upstream_error", "message": "rates unavailable"}
    assert resp.headers["cache-control"] == "no-store"
    assert "SENTINEL" not in resp.text
