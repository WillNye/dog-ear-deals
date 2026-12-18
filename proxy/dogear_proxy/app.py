"""The proxy's ASGI app: `POST /v1/op` (NDJSON stream) and `GET /healthz`.

Request hygiene lives here: a hard body limit, generic `bad_request` errors that never echo input, no
request logging, and an error shield so no exception text reaches a log or a client.
"""

import os
import time
from collections.abc import AsyncIterator, Awaitable, Callable
from dataclasses import dataclass
from typing import TYPE_CHECKING

import boto3
from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from pydantic import ValidationError
from starlette.datastructures import Headers
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.middleware.cors import CORSMiddleware
from starlette.responses import JSONResponse, Response, StreamingResponse
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from dogear_proxy.config import Settings
from dogear_proxy.fx import FxResponse, fetch_ecb_rates
from dogear_proxy.http_client import HttpClient
from dogear_proxy.logs import configure_logging, log_unhandled_error
from dogear_proxy.ops.registry import lookup
from dogear_proxy.schemas import CamelModel, ErrorCode, OpRequest
from dogear_proxy.secrets import DisabledFlag, load_secrets
from dogear_proxy.session import issue_session, verify_session
from dogear_proxy.stream import ErrorLine, OpError, StreamLine, encode_line, run_op
from dogear_proxy.turnstile import verify_turnstile

if TYPE_CHECKING:
    from mypy_boto3_ssm import SSMClient

MAX_BODY_BYTES = 65_536
NDJSON = "application/x-ndjson"
SESSION_HEADER = "x-dogear-session"
_NO_STORE = {"cache-control": "no-store"}
FX_CACHE_CONTROL = "public, max-age=43200"
VIEWER_ADDRESS_HEADER = "cloudfront-viewer-address"


class SessionRequest(CamelModel):
    turnstile_token: str


class SessionResponse(CamelModel):
    session: str
    expires_at: int


def _viewer_ip(request: Request) -> str | None:
    """CloudFront sends `ip:port`; IPv6 addresses contain colons, so split on the last one."""
    address = request.headers.get(VIEWER_ADDRESS_HEADER)
    if not address:
        return None
    return address.rpartition(":")[0] or None


@dataclass(frozen=True)
class AppDeps:
    """Everything the app needs from the outside world, injected so tests can pass fakes.

    The session key and clock are bound into `verify_session` and `issue_session` by closure. `issue_session`
    returns the token and its expiry in epoch milliseconds; `turnstile` takes the widget token and the viewer's IP.
    """

    verify_session: Callable[[str], bool]
    issue_session: Callable[[], tuple[str, int]]
    turnstile: Callable[[str, str | None], Awaitable[bool]]
    disabled_flag: Callable[[], Awaitable[bool]]
    fx_fetcher: Callable[[], Awaitable[FxResponse]]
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

    @app.post("/v1/session")
    async def post_session(request: Request) -> Response:
        try:
            body = SessionRequest.model_validate_json(await request.body())
        except ValidationError:
            return _bad_request()
        if not await deps.turnstile(body.turnstile_token, _viewer_ip(request)):
            return error_response(403, "session_invalid", "verification failed")
        token, expires_at = deps.issue_session()
        payload = SessionResponse(session=token, expires_at=expires_at)
        return JSONResponse(payload.model_dump(by_alias=True), headers=_NO_STORE)

    @app.get("/v1/fx")
    async def get_fx() -> Response:
        try:
            rates = await deps.fx_fetcher()
        except Exception:  # noqa: BLE001 - upstream failures are never cached or echoed
            return error_response(502, "upstream_error", "rates unavailable")
        return JSONResponse(rates.model_dump(by_alias=True), headers={"cache-control": FX_CACHE_CONTROL})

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


def build_lambda_app(ssm: "SSMClient | None" = None) -> FastAPI:
    """Entry point for `run.sh` (uvicorn --factory): settings from env plus the real dependencies.

    Secrets are read from SSM once, here, so this runs per cold start rather than at import. `ssm` is injectable
    for tests; by default a boto3 client in `AWS_REGION` is used.
    """
    settings = Settings.from_env()
    if ssm is None:
        ssm = boto3.client("ssm", region_name=os.environ.get("AWS_REGION"))
    secrets = load_secrets(ssm, settings)
    flag = DisabledFlag(ssm, settings.ssm_disabled_param)
    hostnames = frozenset(settings.turnstile_hostnames)

    async def turnstile(token: str, remote_ip: str | None) -> bool:
        http = HttpClient(frozenset({"challenges.cloudflare.com"}), timeout_s=10.0)
        try:
            return await verify_turnstile(
                token, secret=secrets.turnstile_secret, remote_ip=remote_ip, http=http, allowed_hostnames=hostnames
            )
        finally:
            await http.aclose()

    async def fx_fetcher() -> FxResponse:
        http = HttpClient(frozenset({"www.ecb.europa.eu"}), timeout_s=10.0)
        try:
            return await fetch_ecb_rates(http)
        finally:
            await http.aclose()

    deps = AppDeps(
        verify_session=lambda token: verify_session(token, secrets.hmac_key, time.time()),
        issue_session=lambda: issue_session(secrets.hmac_key, time.time()),
        turnstile=turnstile,
        disabled_flag=flag.is_disabled,
        fx_fetcher=fx_fetcher,
        http_factory=HttpClient,
    )
    return create_app(settings, deps)
