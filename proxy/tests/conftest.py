import base64
import json
import logging
from collections.abc import AsyncIterator, Iterator
from contextlib import asynccontextmanager
from contextvars import ContextVar
from dataclasses import replace
from typing import Any

import httpx
import pytest
from read_only import request_problem

from dogear_proxy.app import AppDeps, create_app
from dogear_proxy.config import Settings
from dogear_proxy.fx import FxResponse
from dogear_proxy.http_client import HttpClient
from dogear_proxy.stream import CheckpointLine, StreamLine
from dogear_proxy.testing.sanitize import scan_text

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


# Every test's fake credentials carry one of these markers (tokens are "FAKE-…", keys are PEM, emails have "@").
SESSION_MARKERS = ("FAKE", "-----BEGIN", "@", GOOD_SESSION, "0123456789abcdef", "fedcba9876543210", "0123456789ABCDEF")
CURSOR_KEYS = frozenset({"op", "page", "token", "done", "index", "args", "state"})


def cursor_problems(cursor: str) -> list[str]:
    """Why a checkpoint cursor would carry session data, if it would. Cursors end up in the browser's backups, so a
    cursor holds positions and counters only: never a token, cookie, key or email."""
    try:
        data = json.loads(base64.urlsafe_b64decode(cursor + "=" * (-len(cursor) % 4)))
    except ValueError:  # not a JSON cursor (system.ping's counter, test stand-ins): only the markers apply
        data = None
    problems: list[str] = []
    if isinstance(data, dict):
        problems += [f"unexpected key {key}" for key in data if key not in CURSOR_KEYS]
        state = data.get("state", {})
        if not isinstance(state, dict) or not all(isinstance(v, int) for v in state.values()):
            problems.append("state holds more than integers")
    text = cursor if data is None else json.dumps(data)
    problems += [f"carries {marker[:4]}…" for marker in SESSION_MARKERS if marker in text]
    return problems


@pytest.fixture(autouse=True)
def cursors_carry_no_session_data(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    """Suite-wide: every checkpoint any op streams during any test is checked by `cursor_problems`."""
    from dogear_proxy import stream

    original = stream.encode_line
    problems: list[str] = []

    def checked(line: StreamLine) -> bytes:
        if isinstance(line, CheckpointLine):
            problems.extend(cursor_problems(line.cursor))
        return original(line)

    monkeypatch.setattr(stream, "encode_line", checked)
    yield
    assert problems == [], "a checkpoint cursor carries session data"


# Text no log record may ever hold: the session markers above, plus the sentinels tests plant in passwords, args and
# upstream bodies. `scan_text` adds the token shapes (JWTs, Amazon tokens, long hex or base64) and email shapes.
LOG_MARKERS = (*SESSION_MARKERS, "SENTINEL", "hunter2")
_OURS = ("dogear_proxy", "dogear_killswitch")


class LeakCatcher(logging.Handler):
    """Collects which rule each log record breaks, never the record's text. Every record of the proxy's own loggers is
    read, at any level. Other loggers only from WARNING up: below that production never writes them (the root logger
    stays at WARNING and `logs.configure_logging` raises httpx and httpcore, which log URLs, to it), and their debug
    output (botocore's model paths, say) trips the token-shape rules without carrying anything."""

    def __init__(self) -> None:
        super().__init__(logging.DEBUG)
        self.setFormatter(logging.Formatter("%(name)s %(levelname)s %(message)s"))
        self.problems: list[str] = []

    def emit(self, record: logging.LogRecord) -> None:
        if not record.name.startswith(_OURS) and record.levelno < logging.WARNING:
            return
        if record.name == "uvicorn.access":
            return  # disabled in production (and `run.sh` passes --no-access-log)
        text = self.format(record)  # with any exception and traceback, as a production handler would write it
        found = [f"marker {marker[:4]}…" for marker in LOG_MARKERS if marker in text] + scan_text(text, [])
        self.problems += [f"{record.name}: {problem}" for problem in found]


@pytest.fixture(autouse=True)
def logs_carry_no_secrets() -> Iterator[None]:
    """Suite-wide: every log record any test produces, at any level, is checked as production would write it. No
    token, cookie, key, email, password or upstream body may appear. Failures name the logger and the rule only."""
    root = logging.getLogger()
    catcher = LeakCatcher()
    level = root.level
    root.addHandler(catcher)
    root.setLevel(logging.DEBUG)
    try:
        yield
    finally:
        root.removeHandler(catcher)
        root.setLevel(level)
    assert catcher.problems == [], f"log records carry secrets: {sorted(set(catcher.problems))}"


CURRENT_OP: ContextVar[str | None] = ContextVar("CURRENT_OP", default=None)
"""The registered op whose handler is running (set by `requests_are_read_only`); None outside any op."""


def _tagged(spec: Any) -> Any:
    async def handler(args: Any, tokens: Any, ctx: Any, cursor: Any) -> Any:
        token = CURRENT_OP.set(spec.name)
        try:
            return await spec.handler(args, tokens, ctx, cursor)
        finally:
            CURRENT_OP.reset(token)

    return handler


@pytest.fixture(autouse=True)
def requests_are_read_only(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    """Suite-wide: every upstream request a registered op sends during any test must be on the read-only allowlist
    (tests/read_only.py) for that op: a GET of a listed path, or one of the named POSTs. Requests outside an op (a
    retailer function called directly, the HTTP client's own tests) are not checked here."""
    from dogear_proxy.ops import registry

    for key, spec in list(registry._REGISTRY.items()):
        monkeypatch.setitem(registry._REGISTRY, key, replace(spec, handler=_tagged(spec)))
    original = HttpClient.request
    problems: list[str] = []

    async def checked(self: HttpClient, method: str, url: str, **kwargs: Any) -> httpx.Response:
        op = CURRENT_OP.get()
        if op is not None and (problem := request_problem(op, method, url, kwargs.get("json"))) is not None:
            problems.append(problem)
        return await original(self, method, url, **kwargs)

    monkeypatch.setattr(HttpClient, "request", checked)
    yield
    assert problems == [], f"ops sent requests off the read-only allowlist: {sorted(set(problems))}"
