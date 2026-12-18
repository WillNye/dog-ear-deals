import asyncio
import json
import logging
from collections.abc import MutableMapping
from typing import Any

import pytest
from conftest import GOOD_SESSION, SITE_ORIGIN, app_client, fake_deps, ndjson, op_body

from dogear_proxy.app import AppDeps, create_app
from dogear_proxy.config import Settings

SESSION = {"x-dogear-session": GOOD_SESSION}
BAD_REQUEST = {"code": "bad_request", "message": "invalid request"}
TOO_LARGE = {"code": "bad_request", "message": "request too large"}


def sized_body(size: int, payload: dict[str, Any], pad_into: dict[str, Any]) -> bytes:
    pad_into["pad"] = ""
    base = len(json.dumps(payload, separators=(",", ":")))
    pad_into["pad"] = "x" * (size - base)
    body = json.dumps(payload, separators=(",", ":")).encode()
    assert len(body) == size
    return body


async def test_op_streams_ndjson() -> None:
    async with app_client() as client:
        resp = await client.post("/v1/op", json=op_body(), headers=SESSION)
    assert resp.status_code == 200
    assert resp.headers["content-type"] == "application/x-ndjson"
    assert resp.headers["cache-control"] == "no-store"
    assert ndjson(resp) == [{"type": "item", "data": {"n": 0}}, {"type": "item", "data": {"n": 1}}, {"type": "done"}]


@pytest.mark.parametrize("headers", [{}, {"x-dogear-session": "forged"}, {"x-dogear-session": ""}])
async def test_op_requires_session(headers: dict[str, str]) -> None:
    async with app_client() as client:
        resp = await client.post("/v1/op", json=op_body(), headers=headers)
    assert resp.status_code == 401
    assert resp.json() == {"code": "session_invalid", "message": "session required"}


@pytest.mark.parametrize(("op", "v"), [("nope.nothing", 1), ("system.ping", 7)])
async def test_unknown_op(op: str, v: int) -> None:
    async with app_client() as client:
        resp = await client.post("/v1/op", json=op_body(op, v), headers=SESSION)
    assert resp.status_code == 200
    assert resp.headers["content-type"] == "application/x-ndjson"
    assert ndjson(resp) == [{"type": "error", "code": "unknown_op", "message": "unknown op", "retryable": False}]


async def test_disabled_flag() -> None:
    async with app_client(fake_deps(disabled=True)) as client:
        op = await client.post("/v1/op", json=op_body(), headers={**SESSION, "origin": SITE_ORIGIN})
        session = await client.post("/v1/session", json={"turnstileToken": "t"})
        health = await client.get("/healthz")
    for resp in (op, session):
        assert resp.status_code == 503
        assert resp.json() == {"code": "disabled", "message": "service paused"}
    assert op.headers["access-control-allow-origin"] == SITE_ORIGIN
    assert health.status_code == 200


async def test_body_70kb_rejected_without_echo(caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.DEBUG)
    payload = op_body(args={"count": 2, "password": "hunter2-SENTINEL"})
    body = sized_body(70_000, payload, payload["args"])
    async with app_client() as client:
        resp = await client.post("/v1/op", content=body, headers={**SESSION, "content-type": "application/json"})
    assert resp.status_code == 413
    assert resp.json() == TOO_LARGE
    assert "SENTINEL" not in resp.text
    assert "SENTINEL" not in caplog.text


async def test_body_limit_holds_without_content_length() -> None:
    payload = op_body(args={"count": 2, "password": "hunter2-SENTINEL"})
    body = sized_body(70_000, payload, payload["args"])

    async def chunks() -> Any:
        for i in range(0, len(body), 8192):
            yield body[i : i + 8192]

    async with app_client() as client:
        resp = await client.post("/v1/op", content=chunks(), headers=SESSION)
    assert "content-length" not in resp.request.headers
    assert resp.status_code == 413
    assert resp.json() == TOO_LARGE


async def test_body_limit_holds_when_content_length_understates() -> None:
    app = create_app(Settings(), fake_deps())
    payload = op_body(args={"count": 2, "password": "hunter2-SENTINEL"})
    body = sized_body(70_000, payload, payload["args"])
    pieces = [body[i : i + 10_000] for i in range(0, len(body), 10_000)]
    incoming: list[dict[str, Any]] = [
        {"type": "http.request", "body": p, "more_body": i < len(pieces) - 1} for i, p in enumerate(pieces)
    ]
    sent: list[MutableMapping[str, Any]] = []

    async def receive() -> dict[str, Any]:
        if incoming:
            return incoming.pop(0)
        await asyncio.sleep(0)
        return {"type": "http.disconnect"}

    async def send(message: MutableMapping[str, Any]) -> None:
        sent.append(message)

    scope = {
        "type": "http",
        "asgi": {"version": "3.0", "spec_version": "2.4"},
        "http_version": "1.1",
        "method": "POST",
        "scheme": "https",
        "path": "/v1/op",
        "raw_path": b"/v1/op",
        "query_string": b"",
        "root_path": "",
        "headers": [
            (b"host", b"test"),
            (b"content-type", b"application/json"),
            (b"content-length", b"100"),
            (b"x-dogear-session", GOOD_SESSION.encode()),
        ],
        "client": ("127.0.0.1", 1234),
        "server": ("test", 443),
    }
    await app(scope, receive, send)
    assert sent[0]["type"] == "http.response.start"
    assert sent[0]["status"] == 413
    response_body = b"".join(m.get("body", b"") for m in sent[1:])
    assert json.loads(response_body) == TOO_LARGE


async def test_body_40kb_ok() -> None:
    payload = op_body(tokens={"amazon": {"password": "hunter2-SENTINEL"}})
    body = sized_body(40_000, payload, payload["tokens"]["amazon"])
    async with app_client() as client:
        resp = await client.post("/v1/op", content=body, headers={**SESSION, "content-type": "application/json"})
    assert resp.status_code == 200
    assert [line["type"] for line in ndjson(resp)] == ["item", "item", "done"]
    assert "SENTINEL" not in resp.text


async def test_body_at_exact_limit_is_accepted() -> None:
    payload = op_body(tokens={"amazon": {}})
    body = sized_body(65_536, payload, payload["tokens"]["amazon"])
    async with app_client() as client:
        resp = await client.post("/v1/op", content=body, headers={**SESSION, "content-type": "application/json"})
    assert resp.status_code == 200
    assert [line["type"] for line in ndjson(resp)] == ["item", "item", "done"]


@pytest.mark.parametrize(
    "content",
    [
        b'{"op":"chirp.signIn","v":"notanint","password":"hunter2-SENTINEL"}',
        b'{"op":"chirp.signIn","v":1,"locale":"xx-hunter2-SENTINEL"}',
        b'{"op":"chirp.signIn", "password":"hunter2-SENTINEL"',
        b'["hunter2-SENTINEL"]',
    ],
)
async def test_validation_error_does_not_echo(content: bytes, caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.DEBUG)
    async with app_client() as client:
        resp = await client.post("/v1/op", content=content, headers={**SESSION, "content-type": "application/json"})
    assert resp.status_code == 400
    assert resp.json() == BAD_REQUEST
    assert "SENTINEL" not in resp.text
    assert "SENTINEL" not in caplog.text


async def test_unknown_top_level_field_is_ignored(caplog: pytest.LogCaptureFixture) -> None:
    """The envelope is not versioned, so a site deployed before the proxy may add fields: they are ignored."""
    caplog.set_level(logging.DEBUG)
    body = op_body(requestId="r-1", clientVersion="9.9.9", password="hunter2-SENTINEL")
    async with app_client() as client:
        resp = await client.post("/v1/op", json=body, headers=SESSION)
    assert resp.status_code == 200
    assert [line["type"] for line in ndjson(resp)] == ["item", "item", "done"]
    assert "SENTINEL" not in resp.text
    assert "SENTINEL" not in caplog.text


async def test_unknown_args_field_is_bad_request_line() -> None:
    async with app_client() as client:
        resp = await client.post(
            "/v1/op", json=op_body(args={"count": 1, "extra": "hunter2-SENTINEL"}), headers=SESSION
        )
    assert resp.status_code == 200
    assert ndjson(resp) == [{"type": "error", "code": "bad_request", "message": "invalid args", "retryable": False}]


@pytest.mark.parametrize("args", [{"count": 5, "delayMs": 24_001}, {"count": 20, "delayMs": 30_000}])
async def test_ping_total_duration_over_cap_is_bad_request(args: dict[str, Any]) -> None:
    async with app_client() as client:
        resp = await client.post("/v1/op", json=op_body(args=args), headers=SESSION)
    assert resp.status_code == 200
    assert ndjson(resp) == [{"type": "error", "code": "bad_request", "message": "invalid args", "retryable": False}]


def test_ping_total_duration_at_cap_is_accepted() -> None:
    from dogear_proxy.ops.system import PingArgs

    assert PingArgs.model_validate({"count": 4, "delayMs": 30_000}).delay_ms == 30_000
    assert PingArgs.model_validate({"count": 20, "delayMs": 6_000}).count == 20


async def test_unknown_route_and_method_are_generic_bad_request() -> None:
    async with app_client() as client:
        missing = await client.get("/nope?password=hunter2-SENTINEL")
        wrong_method = await client.get("/v1/op", headers=SESSION)
    for resp in (missing, wrong_method):
        assert resp.status_code == 400
        assert resp.json() == BAD_REQUEST


async def test_healthz() -> None:
    async with app_client() as client:
        resp = await client.get("/healthz")
    assert resp.status_code == 200
    assert resp.json() == {"ok": True}


PREFLIGHT = {
    "access-control-request-method": "POST",
    "access-control-request-headers": "content-type,x-dogear-session,x-amz-content-sha256",
}


@pytest.mark.parametrize("origin", [SITE_ORIGIN, "http://localhost:5173"])
async def test_cors_preflight_allows_site_origin(origin: str) -> None:
    async with app_client() as client:
        resp = await client.options("/v1/op", headers={"origin": origin, **PREFLIGHT})
    assert resp.status_code == 200
    assert resp.headers["access-control-allow-origin"] == origin
    assert resp.headers["access-control-max-age"] == "7200"
    assert "access-control-allow-credentials" not in resp.headers
    allowed = {h.strip().lower() for h in resp.headers["access-control-allow-headers"].split(",")}
    assert {"content-type", "x-dogear-session", "x-amz-content-sha256"} <= allowed


async def test_cors_preflight_covers_session_and_fx_paths() -> None:
    async with app_client() as client:
        for path, method in (("/v1/session", "POST"), ("/v1/fx", "GET")):
            headers = {"origin": SITE_ORIGIN, **PREFLIGHT, "access-control-request-method": method}
            resp = await client.options(path, headers=headers)
            assert resp.status_code == 200
            assert resp.headers["access-control-allow-origin"] == SITE_ORIGIN


@pytest.mark.parametrize("origin", ["https://evil.example", "https://willnye.github.io.evil.example", "null"])
async def test_cors_preflight_rejects_other_origin(origin: str) -> None:
    async with app_client() as client:
        resp = await client.options("/v1/op", headers={"origin": origin, **PREFLIGHT})
    assert "access-control-allow-origin" not in resp.headers


async def test_cors_header_on_streamed_response() -> None:
    async with app_client() as client:
        resp = await client.post("/v1/op", json=op_body(), headers={**SESSION, "origin": SITE_ORIGIN})
    assert resp.headers["access-control-allow-origin"] == SITE_ORIGIN


def test_settings_from_env() -> None:
    settings = Settings.from_env(
        {
            "ALLOWED_ORIGINS": " https://a.example , http://localhost:5173,",
            "SSM_HMAC_PARAM": "/x/hmac",
            "SSM_TURNSTILE_SECRET_PARAM": "/x/ts",
            "SSM_DISABLED_PARAM": "/x/disabled",
            "TURNSTILE_HOSTNAMES": "a.example,localhost",
        }
    )
    assert settings == Settings(
        allowed_origins=("https://a.example", "http://localhost:5173"),
        ssm_hmac_param="/x/hmac",
        ssm_turnstile_secret_param="/x/ts",
        ssm_disabled_param="/x/disabled",
        turnstile_hostnames=("a.example", "localhost"),
    )
    defaults = Settings.from_env({})
    assert defaults.allowed_origins == ("https://willnye.github.io", "http://localhost:5173")
    assert defaults.ssm_disabled_param == "/dogear/prod/proxy-disabled"


def test_create_app_quiets_http_loggers() -> None:
    create_app(Settings(), fake_deps())
    assert logging.getLogger("httpx").level == logging.WARNING
    assert logging.getLogger("httpcore").level == logging.WARNING


async def test_client_disconnect_cancels_op_and_closes_http(monkeypatch: pytest.MonkeyPatch) -> None:
    """uvicorn speaks ASGI 2.3, so Starlette cancels the stream when the client goes away; cleanup must still run."""
    from dogear_proxy.http_client import HttpClient
    from dogear_proxy.ops import registry
    from dogear_proxy.schemas import OpArgs
    from dogear_proxy.stream import ItemLine, OpContext

    monkeypatch.setattr(registry, "_REGISTRY", dict(registry._REGISTRY))
    events: list[str] = []

    class NoArgs(OpArgs):
        pass

    @registry.op("test.slow", version=1, args=NoArgs, provider=None, hosts=lambda _locale: frozenset())
    async def slow(args: NoArgs, tokens: Any, ctx: OpContext, cursor: str | None) -> None:
        await ctx.emit(ItemLine(data={"n": 0}))
        try:
            await asyncio.sleep(60)
        finally:
            events.append("handler-finished")

    class RecordingClient(HttpClient):
        async def aclose(self) -> None:
            await asyncio.sleep(0)
            await super().aclose()
            events.append("http-closed")

    deps = fake_deps()
    app = create_app(Settings(), AppDeps(**{**deps.__dict__, "http_factory": RecordingClient}))
    body = json.dumps(op_body("test.slow", args={})).encode()
    incoming: list[dict[str, Any]] = [{"type": "http.request", "body": body, "more_body": False}]
    sent: list[MutableMapping[str, Any]] = []
    first_item = asyncio.Event()

    async def receive() -> dict[str, Any]:
        if incoming:
            return incoming.pop(0)
        await first_item.wait()
        return {"type": "http.disconnect"}

    async def send(message: MutableMapping[str, Any]) -> None:
        sent.append(message)
        if message.get("body"):
            first_item.set()

    scope = {
        "type": "http",
        "asgi": {"version": "3.0", "spec_version": "2.3"},
        "http_version": "1.1",
        "method": "POST",
        "scheme": "https",
        "path": "/v1/op",
        "raw_path": b"/v1/op",
        "query_string": b"",
        "root_path": "",
        "headers": [
            (b"host", b"test"),
            (b"content-type", b"application/json"),
            (b"x-dogear-session", b"%s" % GOOD_SESSION.encode()),
        ],
        "client": ("127.0.0.1", 1234),
        "server": ("test", 443),
    }
    await asyncio.wait_for(app(scope, receive, send), timeout=5)
    for _ in range(20):
        if len(events) == 2:
            break
        await asyncio.sleep(0.01)
    assert sorted(events) == ["handler-finished", "http-closed"]


async def test_body_limit_counts_utf8_bytes_not_characters() -> None:
    """A body of CJK text under 65,536 characters but over 65,536 UTF-8 bytes is refused: the client sizes batches by
    encoded bytes (web/src/transport/batching.ts `fitBatches`)."""
    payload = op_body(tokens={"amazon": {"pad": "語" * 30_000}})
    body = json.dumps(payload, ensure_ascii=False).encode()
    assert len(body.decode()) < 65_536 < len(body)
    async with app_client() as client:
        resp = await client.post("/v1/op", content=body, headers={**SESSION, "content-type": "application/json"})
    assert resp.status_code == 413
