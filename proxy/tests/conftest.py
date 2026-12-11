import json
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Any

import httpx

from dogear_proxy.app import AppDeps, create_app
from dogear_proxy.config import Settings
from dogear_proxy.fx import FxResponse
from dogear_proxy.http_client import HttpClient

GOOD_SESSION = "good-session-token-QX7"
SITE_ORIGIN = "https://willnye.github.io"


SESSION_EXPIRES_MS = 1_800_003_600_000


def fake_deps(*, disabled: bool = False, turnstile_ok: bool = True) -> AppDeps:
    async def disabled_flag() -> bool:
        return disabled

    async def turnstile(token: str, remote_ip: str | None) -> bool:
        return turnstile_ok

    async def fx_fetcher() -> FxResponse:
        return FxResponse(date="2026-12-11", per_eur={"EUR": 1.0, "USD": 1.08})

    return AppDeps(
        verify_session=lambda token: token == GOOD_SESSION,
        issue_session=lambda: (GOOD_SESSION, SESSION_EXPIRES_MS),
        turnstile=turnstile,
        disabled_flag=disabled_flag,
        fx_fetcher=fx_fetcher,
        http_factory=HttpClient,
    )


@asynccontextmanager
async def app_client(deps: AppDeps | None = None) -> AsyncIterator[httpx.AsyncClient]:
    app = create_app(Settings(), deps or fake_deps())
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        yield client


def ndjson(resp: httpx.Response) -> list[dict[str, Any]]:
    assert resp.text.endswith("\n")
    return [json.loads(line) for line in resp.text.splitlines()]


def op_body(op: str = "system.ping", v: int = 1, *, args: dict[str, Any] | None = None, **extra: Any) -> dict[str, Any]:
    return {"op": op, "v": v, "locale": "us", "args": {"count": 2} if args is None else args, **extra}
