"""NDJSON stream lines and the driver that runs one op as a stream.

Every stream ends with exactly one terminal line: `done` (normal end) or `error`. A stream that ends with
neither counts as dropped, and the client resumes from its last checkpoint.
"""

import asyncio
import time
from collections.abc import AsyncIterator, Awaitable, Callable
from dataclasses import dataclass
from typing import TYPE_CHECKING, Annotated, Any, Literal

import httpx
from pydantic import Field, ValidationError

from dogear_proxy.http_client import DisallowedRequest, HttpClient
from dogear_proxy.logs import log_op_failure
from dogear_proxy.schemas import CamelModel, ErrorCode, Locale, OpRequest, Provider

if TYPE_CHECKING:
    from dogear_proxy.ops.registry import OpSpec

YIELD_MARGIN_S = 15.0
"""`OpContext.should_yield()` turns True when less than this much of the op's budget remains."""

_QUEUE_MAX = 64
_CLEANUPS: set[asyncio.Task[None]] = set()  # strong refs, so a shielded cleanup is never garbage-collected


class ItemLine(CamelModel):
    type: Literal["item"] = "item"
    data: dict[str, Any]


class ProgressLine(CamelModel):
    type: Literal["progress"] = "progress"
    done: int
    total: int | None = None


class TokensLine(CamelModel):
    type: Literal["tokens"] = "tokens"
    provider: Provider
    tokens: dict[str, Any]


class WarningLine(CamelModel):
    type: Literal["warning"] = "warning"
    code: str
    message: str


class CheckpointLine(CamelModel):
    type: Literal["checkpoint"] = "checkpoint"
    cursor: str


class HeartbeatLine(CamelModel):
    type: Literal["heartbeat"] = "heartbeat"


class DoneLine(CamelModel):
    type: Literal["done"] = "done"
    retry_after_ms: int | None = None
    state: dict[str, Any] | None = None


class ErrorLine(CamelModel):
    type: Literal["error"] = "error"
    code: ErrorCode
    message: str
    retryable: bool


StreamLine = Annotated[
    ItemLine | ProgressLine | TokensLine | WarningLine | CheckpointLine | HeartbeatLine | DoneLine | ErrorLine,
    Field(discriminator="type"),
]


class OpError(Exception):
    """An expected op failure. `message` is sent to the client, so it must never contain input or secrets."""

    def __init__(
        self, code: ErrorCode, message: str, retryable: bool = False, *, upstream_status: int | None = None
    ) -> None:
        super().__init__(message)
        self.code: ErrorCode = code
        self.message = message
        self.retryable = retryable
        self.upstream_status = upstream_status


@dataclass
class OpContext:
    locale: Locale
    http: HttpClient
    emit: Callable[[StreamLine], Awaitable[None]]
    deadline: float
    clock: Callable[[], float] = time.monotonic

    def should_yield(self) -> bool:
        """True when less than 15 s of the op's budget remain: checkpoint and return `DoneLine` soon."""
        return self.deadline - self.clock() < YIELD_MARGIN_S


def encode_line(line: StreamLine) -> bytes:
    return (line.model_dump_json(by_alias=True, exclude_none=True) + "\n").encode()


async def run_op(
    spec: "OpSpec",
    req: OpRequest,
    http_factory: Callable[[frozenset[str]], HttpClient],
    *,
    heartbeat_s: float = 10.0,
    budget_s: float = 300.0,
    clock: Callable[[], float] = time.monotonic,
) -> AsyncIterator[bytes]:
    """Run `spec`'s handler and yield its NDJSON lines, with heartbeats whenever it is quiet for `heartbeat_s`."""
    try:
        args = spec.args.model_validate(req.args)
    except ValidationError:
        yield encode_line(ErrorLine(code="bad_request", message="invalid args", retryable=False))
        return

    tokens = req.tokens.get(spec.provider) if spec.provider is not None else None
    queue: asyncio.Queue[StreamLine] = asyncio.Queue(maxsize=_QUEUE_MAX)

    async def emit(line: StreamLine) -> None:
        if isinstance(line, DoneLine | ErrorLine):
            raise TypeError("terminal lines are returned or raised by the handler, not emitted")
        await queue.put(line)

    http = http_factory(spec.hosts(req.locale))
    ctx = OpContext(locale=req.locale, http=http, emit=emit, deadline=clock() + budget_s, clock=clock)
    task = asyncio.create_task(_run_handler(spec, args, tokens, ctx, req.cursor, queue))
    try:
        while True:
            try:
                line = await asyncio.wait_for(queue.get(), timeout=heartbeat_s)
            except TimeoutError:
                yield encode_line(HeartbeatLine())
                continue
            yield encode_line(line)
            if isinstance(line, DoneLine | ErrorLine):
                return
    finally:
        # On client disconnect Starlette cancels this generator, and anyio keeps re-delivering that cancellation,
        # so cleanup runs as its own task, shielded: it completes even if this await is interrupted.
        cleanup = asyncio.create_task(_cleanup(task, http))
        _CLEANUPS.add(cleanup)
        cleanup.add_done_callback(_CLEANUPS.discard)
        await asyncio.shield(cleanup)


async def _cleanup(task: "asyncio.Task[None]", http: HttpClient) -> None:
    try:
        if not task.done():
            task.cancel()
            await asyncio.wait({task})
    finally:
        await http.aclose()


async def _run_handler(
    spec: "OpSpec",
    args: Any,
    tokens: dict[str, Any] | None,
    ctx: OpContext,
    cursor: str | None,
    queue: "asyncio.Queue[StreamLine]",
) -> None:
    terminal: DoneLine | ErrorLine
    try:
        result = await spec.handler(args, tokens, ctx, cursor)
        terminal = result if result is not None else DoneLine()
    except OpError as exc:
        log_op_failure(spec.name, exc.code, exc.upstream_status)
        terminal = ErrorLine(code=exc.code, message=exc.message, retryable=exc.retryable)
    except DisallowedRequest:
        log_op_failure(spec.name, "disallowed_request", None)
        terminal = ErrorLine(code="upstream_error", message="internal error", retryable=False)
    # Deliberately broad: any handler failure becomes a generic error line. Never log or echo the exception
    # itself, which may carry input or secrets.
    except Exception as exc:  # noqa: BLE001
        status = exc.response.status_code if isinstance(exc, httpx.HTTPStatusError) else None
        log_op_failure(spec.name, "upstream_error", status)
        terminal = ErrorLine(code="upstream_error", message="internal error", retryable=True)
    await queue.put(terminal)
