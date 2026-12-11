import json
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Any

import httpx

from dogear_proxy.app import AppDeps, create_app
from dogear_proxy.config import Settings
from dogear_proxy.http_client import HttpClient

GOOD_SESSION = "good-session-token-QX7"
SITE_ORIGIN = "https://willnye.github.io"


def _not_in_task_3(*_args: Any, **_kwargs: Any) -> Any:
    raise AssertionError("not used by Task 3 routes")


def fake_deps(*, disabled: bool = False) -> AppDeps:
    async def disabled_flag() -> bool:
        return disabled

    return AppDeps(
        verify_session=lambda token: token == GOOD_SESSION,
        issue_session=_not_in_task_3,
        turnstile=_not_in_task_3,
        disabled_flag=disabled_flag,
        fx_fetcher=_not_in_task_3,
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
