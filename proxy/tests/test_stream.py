import asyncio
import json
import logging
import re
import selectors
from collections.abc import AsyncGenerator, Callable
from pathlib import Path
from typing import Any, cast

import pytest
from pydantic import BaseModel

from dogear_proxy.http_client import HttpClient
from dogear_proxy.ops.registry import OpSpec, lookup
from dogear_proxy.schemas import OpRequest
from dogear_proxy.stream import CheckpointLine, DoneLine, ItemLine, OpContext, OpError, run_op


class _VirtualSelector(selectors.DefaultSelector):
    """Never blocks: when nothing is ready, it jumps virtual time forward by the requested timeout."""

    def __init__(self) -> None:
        super().__init__()
        self.now = 0.0

    def select(self, timeout: float | None = None) -> Any:
        events = super().select(0 if timeout is not None else None)
        if not events and timeout:
            self.now += timeout
        return events


class VirtualTimeLoop(asyncio.SelectorEventLoop):
    """An event loop whose clock is fake, so `asyncio.sleep(25)` completes instantly."""

    def __init__(self) -> None:
        self._vsel = _VirtualSelector()
        super().__init__(self._vsel)

    def time(self) -> float:
        return float(self._vsel.now)


class NoArgs(BaseModel):
    pass


def make_spec(handler: Callable[..., Any], *, args: type[BaseModel] = NoArgs, provider: Any = None) -> OpSpec:
    return OpSpec(
        name="test.op", version=1, args=args, provider=provider, hosts=lambda _locale: frozenset(), handler=handler
    )


REQ = OpRequest(op="test.op", v=1, locale="us")


def http_factory(hosts: frozenset[str]) -> HttpClient:
    return HttpClient(hosts)


async def collect(spec: OpSpec, req: OpRequest = REQ, **kw: Any) -> list[bytes]:
    return [chunk async for chunk in run_op(spec, req, http_factory, **kw)]


def parse(chunks: list[bytes]) -> list[dict[str, Any]]:
    return [json.loads(c) for c in chunks]


async def test_ndjson_lines_end_with_done() -> None:
    async def handler(args: Any, tokens: Any, ctx: OpContext, cursor: str | None) -> None:
        await ctx.emit(ItemLine(data={"n": 0}))
        await ctx.emit(ItemLine(data={"n": 1}))

    chunks = await collect(make_spec(handler))
    assert [line["type"] for line in parse(chunks)] == ["item", "item", "done"]
    assert all(isinstance(c, bytes) and c.endswith(b"\n") and c.count(b"\n") == 1 for c in chunks)
    assert parse(chunks)[0] == {"type": "item", "data": {"n": 0}}
    assert parse(chunks)[-1] == {"type": "done"}


def test_heartbeat_when_quiet() -> None:
    async def handler(args: Any, tokens: Any, ctx: OpContext, cursor: str | None) -> None:
        await ctx.emit(ItemLine(data={"n": 0}))
        await asyncio.sleep(25)
        await ctx.emit(ItemLine(data={"n": 1}))

    with asyncio.Runner(loop_factory=VirtualTimeLoop) as runner:
        loop = runner.get_loop()
        chunks = runner.run(collect(make_spec(handler), clock=loop.time))
        assert loop.time() >= 25

    types = [line["type"] for line in parse(chunks)]
    assert types[0] == "item"
    assert types[-2:] == ["item", "done"]
    between = types[1:-2]
    assert len(between) >= 2
    assert set(between) == {"heartbeat"}
    assert parse(chunks)[1] == {"type": "heartbeat"}


async def test_operror_becomes_error_line() -> None:
    async def handler(args: Any, tokens: Any, ctx: OpContext, cursor: str | None) -> None:
        await ctx.emit(ItemLine(data={"n": 0}))
        raise OpError("auth_expired", "x")

    lines = parse(await collect(make_spec(handler)))
    assert lines[-1] == {"type": "error", "code": "auth_expired", "message": "x", "retryable": False}
    assert "done" not in [line["type"] for line in lines]


async def test_unexpected_exception_is_generic(caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.DEBUG)

    async def handler(args: Any, tokens: Any, ctx: OpContext, cursor: str | None) -> None:
        raise ValueError("secret-token-123")

    chunks = await collect(make_spec(handler))
    lines = parse(chunks)
    assert lines[-1] == {"type": "error", "code": "upstream_error", "message": "internal error", "retryable": True}
    assert "done" not in [line["type"] for line in lines]
    assert not any(b"secret-token-123" in c for c in chunks)
    assert "secret-token-123" not in caplog.text
    for record in caplog.records:
        assert "secret-token-123" not in logging.Formatter().format(record)
    assert any("test.op" in r.getMessage() and "upstream_error" in r.getMessage() for r in caplog.records)


async def test_should_yield_near_budget() -> None:
    now = [0.0]
    seen: list[bool] = []

    async def handler(args: Any, tokens: Any, ctx: OpContext, cursor: str | None) -> None:
        seen.append(ctx.should_yield())
        now[0] = 286.0
        seen.append(ctx.should_yield())

    await collect(make_spec(handler), budget_s=300, clock=lambda: now[0])
    assert seen == [False, True]


async def test_done_line_from_handler_uses_camel_case() -> None:
    async def handler(args: Any, tokens: Any, ctx: OpContext, cursor: str | None) -> DoneLine:
        await ctx.emit(CheckpointLine(cursor="c1"))
        return DoneLine(retry_after_ms=1500)

    lines = parse(await collect(make_spec(handler)))
    assert lines == [{"type": "checkpoint", "cursor": "c1"}, {"type": "done", "retryAfterMs": 1500}]


async def test_invalid_args_is_bad_request_without_echo() -> None:
    class Args(BaseModel):
        count: int

    async def handler(args: Any, tokens: Any, ctx: OpContext, cursor: str | None) -> None:
        raise AssertionError("handler must not run")

    req = OpRequest(op="test.op", v=1, locale="us", args={"count": "hunter2-SENTINEL"})
    chunks = await collect(make_spec(handler, args=Args), req)
    assert parse(chunks) == [{"type": "error", "code": "bad_request", "message": "invalid args", "retryable": False}]
    assert not any(b"SENTINEL" in c for c in chunks)


async def test_handler_receives_validated_args_provider_tokens_and_cursor() -> None:
    class Args(BaseModel):
        count: int

    got: dict[str, Any] = {}

    async def handler(args: Any, tokens: Any, ctx: OpContext, cursor: str | None) -> None:
        got.update(args=args, tokens=tokens, cursor=cursor, locale=ctx.locale)

    req = OpRequest.model_validate(
        {
            "op": "test.op",
            "v": 1,
            "locale": "uk",
            "cursor": "abc",
            "args": {"count": 3},
            "tokens": {"chirp": {"t": "c"}, "kobo": {"t": "k"}},
        }
    )
    await collect(make_spec(handler, args=Args, provider="chirp"), req)
    assert got == {"args": Args(count=3), "tokens": {"t": "c"}, "cursor": "abc", "locale": "uk"}


async def test_emitting_a_terminal_line_is_an_internal_error() -> None:
    async def handler(args: Any, tokens: Any, ctx: OpContext, cursor: str | None) -> None:
        await ctx.emit(DoneLine())

    lines = parse(await collect(make_spec(handler)))
    assert lines == [{"type": "error", "code": "upstream_error", "message": "internal error", "retryable": True}]


def test_op_request_ignores_unknown_top_level_fields() -> None:
    req = OpRequest.model_validate({"op": "x.y", "v": 1, "locale": "us", "requestId": "r-1"})
    assert req.model_dump() == {"op": "x.y", "v": 1, "locale": "us", "cursor": None, "args": {}, "tokens": {}}


def _raise_in_task_group(*errors: BaseException) -> Callable[..., Any]:
    async def handler(args: Any, tokens: Any, ctx: OpContext, cursor: str | None) -> None:
        async def fail(exc: BaseException) -> None:
            await asyncio.sleep(0)
            raise exc

        async with asyncio.TaskGroup() as tg:
            for exc in errors:
                tg.create_task(fail(exc))

    return handler


async def test_operror_inside_task_group_keeps_its_code(caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.DEBUG)
    handler = _raise_in_task_group(OpError("auth_expired", "sign in again", upstream_status=401))
    lines = parse(await collect(make_spec(handler)))
    assert lines == [{"type": "error", "code": "auth_expired", "message": "sign in again", "retryable": False}]
    assert [r.getMessage() for r in caplog.records if r.name == "dogear_proxy"] == [
        '{"event": "op_failure", "op": "test.op", "code": "auth_expired", "upstreamStatus": 401}'
    ]


async def test_task_group_prefers_non_retryable_operror() -> None:
    async def nested(args: Any, tokens: Any, ctx: OpContext, cursor: str | None) -> None:
        raise ExceptionGroup(
            "outer",
            [
                ValueError("secret-token-123"),
                ExceptionGroup("inner", [OpError("throttled", "slow down", retryable=True)]),
                OpError("auth_expired", "sign in again"),
                OpError("upstream_error", "later", retryable=False),
            ],
        )

    lines = parse(await collect(make_spec(nested)))
    assert lines == [{"type": "error", "code": "auth_expired", "message": "sign in again", "retryable": False}]

    only_retryable = _raise_in_task_group(ValueError("x"), OpError("throttled", "slow down", retryable=True))
    lines = parse(await collect(make_spec(only_retryable)))
    assert lines == [{"type": "error", "code": "throttled", "message": "slow down", "retryable": True}]


async def test_disallowed_request_inside_task_group_is_not_retryable() -> None:
    from dogear_proxy.http_client import DisallowedRequest

    lines = parse(await collect(make_spec(_raise_in_task_group(ValueError("x"), DisallowedRequest("host")))))
    assert lines == [{"type": "error", "code": "upstream_error", "message": "internal error", "retryable": False}]


async def test_task_group_without_operror_is_generic() -> None:
    chunks = await collect(make_spec(_raise_in_task_group(ValueError("secret-token-123"), KeyError("k"))))
    assert parse(chunks) == [
        {"type": "error", "code": "upstream_error", "message": "internal error", "retryable": True}
    ]
    assert not any(b"secret-token-123" in c for c in chunks)


def test_cleanup_is_bounded_when_handler_swallows_cancellation(caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.DEBUG)
    events: list[str] = []

    class RecordingClient(HttpClient):
        async def aclose(self) -> None:
            await super().aclose()
            events.append("http-closed")

    async def stubborn(args: Any, tokens: Any, ctx: OpContext, cursor: str | None) -> None:
        await ctx.emit(ItemLine(data={"n": 0}))
        try:
            await asyncio.sleep(3600)
        except asyncio.CancelledError:
            events.append("swallowed")
        await asyncio.sleep(60)  # keeps running after cancellation
        events.append("handler-finished")

    async def scenario(loop: asyncio.AbstractEventLoop) -> float:
        gen = run_op(make_spec(stubborn), REQ, RecordingClient, clock=loop.time)
        assert json.loads(await anext(gen))["type"] == "item"
        started = loop.time()
        await cast(AsyncGenerator[bytes], gen).aclose()
        elapsed = loop.time() - started
        assert events == ["swallowed", "http-closed"]
        await asyncio.sleep(120)  # let the stubborn handler end so the loop closes cleanly
        return elapsed

    with asyncio.Runner(loop_factory=VirtualTimeLoop) as runner:
        elapsed = runner.run(scenario(runner.get_loop()))

    assert 5 <= elapsed < 6
    assert events == ["swallowed", "http-closed", "handler-finished"]
    assert [r.getMessage() for r in caplog.records if r.name == "dogear_proxy"] == [
        '{"event": "cleanup_timeout", "op": "test.op"}'
    ]


def test_lookup_supports_current_and_previous_version(monkeypatch: pytest.MonkeyPatch) -> None:
    from dogear_proxy.ops import registry

    monkeypatch.setattr(registry, "_REGISTRY", {})

    async def handler(args: Any, tokens: Any, ctx: OpContext, cursor: str | None) -> None:
        return None

    for version in (1, 2, 3):
        registry.op("test.versions", version=version, args=NoArgs, provider=None, hosts=lambda _l: frozenset())(handler)

    assert registry.lookup("test.versions", 3).version == 3
    assert registry.lookup("test.versions", 2).version == 2
    for bad_version in (1, 4):
        with pytest.raises(OpError) as exc:
            registry.lookup("test.versions", bad_version)
        assert exc.value.code == "unknown_op"
    with pytest.raises(OpError):
        registry.lookup("test.missing", 1)


def test_duplicate_registration_is_rejected(monkeypatch: pytest.MonkeyPatch) -> None:
    from dogear_proxy.ops import registry

    monkeypatch.setattr(registry, "_REGISTRY", {})

    async def handler(args: Any, tokens: Any, ctx: OpContext, cursor: str | None) -> None:
        return None

    deco = registry.op("test.dup", version=1, args=NoArgs, provider=None, hosts=lambda _l: frozenset())
    deco(handler)
    with pytest.raises(ValueError):
        deco(handler)


def test_system_ping_is_registered() -> None:
    spec = lookup("system.ping", 1)
    assert spec.provider is None
    assert spec.hosts("us") == frozenset()


async def test_system_ping_ends_with_more_when_out_of_budget() -> None:
    now = [0.0]

    def clock() -> float:
        now[0] += 100.0  # every budget check moves the clock on
        return now[0]

    spec = lookup("system.ping", 1)
    req = OpRequest(op="system.ping", v=1, locale="us", args={"count": 5})
    lines = [json.loads(c) for c in await collect(spec, req, budget_s=300, clock=clock)]
    assert lines[-2]["type"] == "checkpoint"
    assert lines[-1] == {"type": "done", "state": {"more": True}}


async def test_run_op_bounds_the_ops_requests_inside_the_lambda_headroom() -> None:
    """Every request of an op ends by budget + `REQUEST_GRACE_S`, which leaves the Lambda time to finish the stream:
    a chain of retries and a refresh started just before the yield margin can't outlive the invocation."""
    from dogear_proxy.ops.registry import lookup
    from dogear_proxy.schemas import OpRequest
    from dogear_proxy.stream import REQUEST_GRACE_S, run_op

    clients: list[HttpClient] = []

    def factory(hosts: frozenset[str]) -> HttpClient:
        clients.append(HttpClient(hosts))
        return clients[-1]

    req = OpRequest.model_validate({"op": "system.ping", "v": 1, "locale": "us", "args": {"count": 1}})
    _ = [line async for line in run_op(lookup("system.ping", 1), req, factory, budget_s=300.0, clock=lambda: 1000.0)]
    assert clients[0].deadline == 1000.0 + 300.0 + REQUEST_GRACE_S
    lambda_tf = (Path(__file__).resolve().parents[2] / "infra/stacks/proxy/lambda.tf").read_text()
    found = re.search(r"^\s*timeout\s*=\s*(\d+)", lambda_tf, re.MULTILINE)
    assert found is not None
    assert 300.0 + REQUEST_GRACE_S <= int(found.group(1)) - 15.0  # time left to emit `done` and close
