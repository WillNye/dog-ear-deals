"""NDJSON stream lines and the driver that runs one op as a stream.

Every stream ends with exactly one terminal line: `done` (normal end) or `error`. A stream that ends with
neither counts as dropped, and the client resumes from its last checkpoint.
"""

import asyncio
import time
from collections.abc import AsyncIterator, Awaitable, Callable, Iterator
from dataclasses import dataclass
from typing import TYPE_CHECKING, Annotated, Any, Literal

import httpx
from pydantic import ConfigDict, Field, ValidationError

from dogear_proxy.http_client import DisallowedRequest, HttpClient
from dogear_proxy.logs import log_cleanup_timeout, log_op_failure
from dogear_proxy.schemas import CamelModel, ErrorCode, Locale, OpRequest, Provider

if TYPE_CHECKING:
    from dogear_proxy.ops.registry import OpSpec

YIELD_MARGIN_S = 15.0
"""`OpContext.should_yield()` turns True when less than this much of the op's budget remains."""

REQUEST_GRACE_S = 30.0
"""No upstream request of an op runs past its budget plus this (`HttpClient.set_deadline`). The Lambda's timeout
(360 s) leaves 60 s after the 300 s budget: a unit started just before the yield margin, even a chain of retries and a
refresh, ends with time left to emit `done` and close the stream. Killed mid-request instead, a Kobo refresh could
rotate the refresh token without the new one ever reaching the client."""

CLEANUP_TIMEOUT_S = 5.0
"""How long cleanup waits for a cancelled handler to stop before closing its HttpClient regardless."""

_QUEUE_MAX = 64
_CLEANUPS: set[asyncio.Task[None]] = set()  # strong refs, so a shielded cleanup is never garbage-collected


def _absent_when_none(schema: dict[str, Any]) -> None:
    """A line's schema when `encode_line` leaves out its unset fields (`exclude_none`): a field that defaults to None
    is optional and never null, so the generated type says `field?: T`. Every other field (each line's literal `type`
    included) stays required."""
    required = schema.get("required", [])
    for name, prop in schema.get("properties", {}).items():
        options = prop.get("anyOf")
        if prop.get("default", ...) is not None or not isinstance(options, list) or {"type": "null"} not in options:
            continue
        kept = [option for option in options if option != {"type": "null"}]
        prop.pop("anyOf")
        prop.pop("default")
        if len(kept) == 1:
            prop.update(kept[0])
        else:
            prop["anyOf"] = kept
        if name in required:
            required.remove(name)


class ItemLine(CamelModel):
    type: Literal["item"] = "item"
    data: dict[str, Any]


class ProgressLine(CamelModel):
    model_config = ConfigDict(json_schema_extra=_absent_when_none)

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
    """`retryAfterMs` is sent only when throttling raised the pace, and `state` only by ops that report one. Unset,
    each is left off the line, never sent as null."""

    model_config = ConfigDict(json_schema_extra=_absent_when_none)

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


class OutOfBudget(Exception):
    """The op's budget can't cover the next step: a paced wait that would end past the deadline, or a retry started
    while the op should yield. Never an error for the client: `run_batch` leaves the unit unfinished (the checkpoint
    stops before it) and `stream_pages` stops after its last checkpoint; both end with `done` + `state.more`, and the
    client resumes from that checkpoint."""


@dataclass
class OpContext:
    locale: Locale
    http: HttpClient
    emit: Callable[[StreamLine], Awaitable[None]]
    deadline: float
    clock: Callable[[], float] = time.monotonic
    sleep: Callable[[float], Awaitable[None]] = asyncio.sleep
    """Waits that pace upstream requests go through `sleep`, so tests can run them on a fake clock."""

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
    sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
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
    ctx = OpContext(locale=req.locale, http=http, emit=emit, deadline=clock() + budget_s, clock=clock, sleep=sleep)
    http.set_deadline(ctx.deadline + REQUEST_GRACE_S, clock)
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
        cleanup = asyncio.create_task(_cleanup(spec.name, task, http))
        _CLEANUPS.add(cleanup)
        cleanup.add_done_callback(_CLEANUPS.discard)
        await asyncio.shield(cleanup)


async def _cleanup(op: str, task: "asyncio.Task[None]", http: HttpClient) -> None:
    try:
        if not task.done():
            task.cancel()
            _, pending = await asyncio.wait({task}, timeout=CLEANUP_TIMEOUT_S)
            if pending:  # the handler swallowed cancellation; closing its client makes further requests fail fast
                log_cleanup_timeout(op)
    finally:
        await http.aclose()


def _leaves(exc: BaseException) -> Iterator[BaseException]:
    """Depth-first leaves of a (possibly nested) exception group."""
    if isinstance(exc, BaseExceptionGroup):
        for inner in exc.exceptions:
            yield from _leaves(inner)
    else:
        yield exc


def _group_error(group: ExceptionGroup[Exception]) -> OpError | DisallowedRequest | None:
    """The error a group stands for: the first non-retryable OpError, else the first OpError, else the first
    DisallowedRequest, depth-first. None means a generic failure."""
    leaves = list(_leaves(group))
    op_errors = [e for e in leaves if isinstance(e, OpError)]
    chosen = next((e for e in op_errors if not e.retryable), op_errors[0] if op_errors else None)
    if chosen is not None:
        return chosen
    return next((e for e in leaves if isinstance(e, DisallowedRequest)), None)


def _upstream_status(exc: BaseException) -> int | None:
    for leaf in _leaves(exc):
        if isinstance(leaf, httpx.HTTPStatusError):
            return leaf.response.status_code
    return None


def _op_error_line(op: str, exc: OpError) -> ErrorLine:
    log_op_failure(op, exc.code, exc.upstream_status)
    return ErrorLine(code=exc.code, message=exc.message, retryable=exc.retryable)


def _disallowed_line(op: str) -> ErrorLine:
    log_op_failure(op, "disallowed_request", None)
    return ErrorLine(code="upstream_error", message="internal error", retryable=False)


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
        terminal = _op_error_line(spec.name, exc)
    except DisallowedRequest:
        terminal = _disallowed_line(spec.name)
    # Deliberately broad: any handler failure becomes an error line. Never log or echo the exception itself,
    # which may carry input or secrets. A TaskGroup's ExceptionGroup keeps the code of the OpError inside it.
    except Exception as exc:  # noqa: BLE001
        found = _group_error(exc) if isinstance(exc, ExceptionGroup) else None
        if isinstance(found, OpError):
            terminal = _op_error_line(spec.name, found)
        elif isinstance(found, DisallowedRequest):
            terminal = _disallowed_line(spec.name)
        else:
            log_op_failure(spec.name, "upstream_error", _upstream_status(exc))
            terminal = ErrorLine(code="upstream_error", message="internal error", retryable=True)
    await queue.put(terminal)
