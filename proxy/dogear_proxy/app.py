"""The proxy's ASGI app: `POST /v1/op` (NDJSON stream) and `GET /healthz`.

Request hygiene lives here: a hard body limit, generic `bad_request` errors that never echo input, no
request logging, and an error shield so no exception text reaches a log or a client.
"""

from collections.abc import AsyncIterator, Awaitable, Callable
from dataclasses import dataclass
from typing import Any

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from pydantic import ValidationError
from starlette.datastructures import Headers
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.middleware.cors import CORSMiddleware
from starlette.responses import JSONResponse, Response, StreamingResponse
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from dogear_proxy.config import Settings
from dogear_proxy.http_client import HttpClient
from dogear_proxy.logs import configure_logging, log_unhandled_error
from dogear_proxy.ops.registry import lookup
from dogear_proxy.schemas import ErrorCode, OpRequest
from dogear_proxy.stream import ErrorLine, OpError, StreamLine, encode_line, run_op

MAX_BODY_BYTES = 65_536
NDJSON = "application/x-ndjson"
SESSION_HEADER = "x-dogear-session"
_NO_STORE = {"cache-control": "no-store"}


@dataclass(frozen=True)
class AppDeps:
    """Everything the app needs from the outside world, injected so tests can pass fakes.

    `issue_session`, `turnstile` and `fx_fetcher` serve `/v1/session` and `/v1/fx`, which arrive in Task 4.
    """

    verify_session: Callable[[str], bool]
    issue_session: Callable[..., Any]
    turnstile: Callable[..., Any]
    disabled_flag: Callable[[], Awaitable[bool]]
    fx_fetcher: Callable[..., Any]
    http_factory: Callable[[frozenset[str]], HttpClient]


def error_response(status: int, code: ErrorCode, message: str) -> JSONResponse:
    return JSONResponse({"code": code, "message": message}, status_code=status, headers=_NO_STORE)


def _bad_request() -> JSONResponse:
    return error_response(400, "bad_request", "invalid request")


class _BodyLimit:
    """Buffer the request body, rejecting it once it exceeds `max_bytes`, whatever Content-Length claims."""

    def __init__(self, app: ASGIApp, max_bytes: int) -> None:
        self.app = app
        self.max_bytes = max_bytes

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        too_large = error_response(413, "bad_request", "request too large")
        declared = Headers(scope=scope).get("content-length")
        if declared is not None and not declared.isdigit():
            await _bad_request()(scope, receive, send)
            return
        if declared is not None and int(declared) > self.max_bytes:
            await too_large(scope, receive, send)
            return

        body = bytearray()
        while True:
            message = await receive()
            if message["type"] == "http.disconnect":
                return
            body += message.get("body", b"")
            if len(body) > self.max_bytes:
                await too_large(scope, receive, send)
                return
            if not message.get("more_body", False):
                break

        replayed = False

        async def replay() -> Message:
            nonlocal replayed
            if not replayed:
                replayed = True
                return {"type": "http.request", "body": bytes(body), "more_body": False}
            return await receive()

        await self.app(scope, replay, send)


class _DisabledGate:
    """While the kill switch's flag is set, every `/v1/` route answers 503 `disabled`."""

    def __init__(self, app: ASGIApp, disabled_flag: Callable[[], Awaitable[bool]]) -> None:
        self.app = app
        self.disabled_flag = disabled_flag

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] == "http" and scope["path"].startswith("/v1/") and await self.disabled_flag():
            await error_response(503, "disabled", "service paused")(scope, receive, send)
            return
        await self.app(scope, receive, send)


class _ErrorShield:
    """Stop unhandled exceptions before the server logs them with their message, and answer a generic 500."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        started = False

        async def tracking_send(message: Message) -> None:
            nonlocal started
            if message["type"] == "http.response.start":
                started = True
            await send(message)

        try:
            await self.app(scope, receive, tracking_send)
        except Exception:  # noqa: BLE001 - deliberately broad; the exception's text must not reach any log
            log_unhandled_error()
            if not started:
                await error_response(500, "upstream_error", "internal error")(scope, receive, send)


def _ndjson(lines: AsyncIterator[bytes]) -> StreamingResponse:
    return StreamingResponse(lines, media_type=NDJSON, headers=_NO_STORE)


async def _single(line: StreamLine) -> AsyncIterator[bytes]:
    yield encode_line(line)


def create_app(settings: Settings, deps: AppDeps) -> FastAPI:
    configure_logging()
    app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)

    async def bad_request_handler(request: Request, exc: Exception) -> Response:
        return _bad_request()

    app.add_exception_handler(RequestValidationError, bad_request_handler)
    app.add_exception_handler(StarletteHTTPException, bad_request_handler)

    @app.get("/healthz")
    async def healthz() -> dict[str, bool]:
        return {"ok": True}

    @app.post("/v1/op")
    async def post_op(request: Request) -> Response:
        token = request.headers.get(SESSION_HEADER)
        if not token or not deps.verify_session(token):
            return error_response(401, "session_invalid", "session required")
        try:
            req = OpRequest.model_validate_json(await request.body())
        except ValidationError:
            return _bad_request()
        try:
            spec = lookup(req.op, req.v)
        except OpError as exc:
            return _ndjson(_single(ErrorLine(code=exc.code, message=exc.message, retryable=exc.retryable)))
        return _ndjson(run_op(spec, req, deps.http_factory))

    # Starlette wraps in reverse order: the last middleware added is the outermost.
    app.add_middleware(_BodyLimit, max_bytes=MAX_BODY_BYTES)
    app.add_middleware(_DisabledGate, disabled_flag=deps.disabled_flag)
    app.add_middleware(_ErrorShield)
    app.add_middleware(
        CORSMiddleware,
        allow_origins=list(settings.allowed_origins),
        allow_methods=["GET", "POST", "OPTIONS"],
        allow_headers=["content-type", SESSION_HEADER, "x-amz-content-sha256"],
        allow_credentials=False,
        max_age=7200,
    )
    return app


def build_lambda_app() -> FastAPI:
    """Entry point for `run.sh` (uvicorn --factory): settings from env plus the real dependencies."""
    raise NotImplementedError("wired in Task 4")
