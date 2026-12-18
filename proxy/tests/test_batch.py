"""The batch runner, driven through `run_op` by a fake op registered here. Each test sets `SCENARIO`."""

import asyncio
import base64
import json
from collections.abc import Awaitable, Callable, Mapping
from dataclasses import dataclass, field
from typing import Any

import pytest
from op_helpers import FakeTime, checkpoints, decode_b64_json, items, run_lines, types

from dogear_proxy.contracts import MatchOutcome
from dogear_proxy.ops.batch import (
    BatchStart,
    args_fingerprint,
    decode_batch_cursor,
    encode_batch_cursor,
    run_batch,
)
from dogear_proxy.ops.registry import op
from dogear_proxy.retailers import GiveUp
from dogear_proxy.schemas import Locale, OpArgs
from dogear_proxy.stream import DoneLine, OpContext, OpError, OutOfBudget, StreamLine, WarningLine

OP = "test.batch"


class FakeBatchArgs(OpArgs):
    keys: list[str]
    concurrency: int = 2


@dataclass
class Scenario:
    work: Callable[[str], Awaitable[None]] | None = None
    state: Callable[[], Mapping[str, int]] = dict
    started: list[str] = field(default_factory=list)
    finished: list[str] = field(default_factory=list)


SCENARIO = Scenario()


def _no_hosts(locale: Locale) -> frozenset[str]:
    return frozenset()


@op(OP, version=1, args=FakeBatchArgs, provider=None, hosts=_no_hosts)
async def fake_batch(
    args: FakeBatchArgs, tokens: dict[str, Any] | None, ctx: OpContext, cursor: str | None
) -> DoneLine:
    scenario = SCENARIO
    start = decode_batch_cursor(cursor, OP, args_fingerprint(args.keys))

    async def work(key: str) -> MatchOutcome:
        scenario.started.append(key)
        if scenario.work is not None:
            await scenario.work(key)
        scenario.finished.append(key)
        return MatchOutcome(key=key, status="not_found", reason="not_found")

    return await run_batch(
        ctx, OP, args.keys, args.keys, work, concurrency=args.concurrency, start=start, state=scenario.state
    )


@pytest.fixture(autouse=True)
def scenario() -> Scenario:
    global SCENARIO
    SCENARIO = Scenario()
    return SCENARIO


async def run(keys: list[str], *, concurrency: int = 2, cursor: str | None = None, time: FakeTime | None = None) -> Any:
    return await run_lines(OP, None, None, args={"keys": keys, "concurrency": concurrency}, cursor=cursor, time=time)


def progress(lines: list[dict[str, Any]]) -> list[tuple[int, int]]:
    return [(line["done"], line["total"]) for line in lines if line["type"] == "progress"]


async def test_batch_emits_items_progress_and_done(scenario: Scenario) -> None:
    lines = await run(["a", "b", "c"])
    assert sorted(i["key"] for i in items(lines)) == ["a", "b", "c"]
    assert items(lines)[0] == {
        "key": "a",
        "status": "not_found",
        "reason": "not_found",
        "ebookAsin": None,
        "audiobookIsbn": None,
        "imageUrl": None,
    }
    assert progress(lines) == [(1, 3), (2, 3), (3, 3)]
    assert lines[-1] == {"type": "done"}
    assert types(lines).count("checkpoint") == 3
    assert decode_b64_json(checkpoints(lines)[-1])["index"] == 3


async def test_batch_checkpoint_is_contiguous_prefix(scenario: Scenario) -> None:
    b_done = asyncio.Event()

    async def work(key: str) -> None:
        if key == "a":
            await b_done.wait()  # unit 0 finishes only after unit 1
        elif key == "b":
            b_done.set()

    scenario.work = work
    lines = await run(["a", "b", "c"], concurrency=2)
    assert [i["key"] for i in items(lines)][:2] == ["b", "a"]
    kinds = types(lines)
    first_item, second_item = [n for n, kind in enumerate(kinds) if kind == "item"][:2]
    assert "checkpoint" not in kinds[first_item:second_item]  # b alone advances nothing
    assert decode_b64_json(checkpoints(lines)[0])["index"] == 2  # a's completion covers a and b
    assert lines[-1] == {"type": "done"}


async def test_batch_yields_when_budget_low(scenario: Scenario) -> None:
    time = FakeTime()

    async def work(key: str) -> None:
        if key == "a":
            time.now = 290.0  # 10 s of the 300 s budget left: under the 15 s margin

    scenario.work = work
    lines = await run(["a", "b", "c"], concurrency=1, time=time)
    assert lines[-1] == {"type": "done", "state": {"more": True}}
    assert decode_b64_json(checkpoints(lines)[-1])["index"] == 1
    assert scenario.started == ["a"]


async def test_batch_starts_one_unit_even_when_yielding_at_start(scenario: Scenario) -> None:
    time = FakeTime()

    async def work(key: str) -> None:
        return None

    scenario.work = work
    time.now = 0.0

    real_clock = time.clock
    calls = {"n": 0}

    def late_clock() -> float:
        # The first read sets the deadline (clock() + budget); every later read is past the yield margin.
        calls["n"] += 1
        return real_clock() if calls["n"] == 1 else 295.0

    time.clock = late_clock  # type: ignore[method-assign]
    lines = await run(["a", "b", "c"], concurrency=2, time=time)
    assert scenario.started == ["a"]
    assert [i["key"] for i in items(lines)] == ["a"]
    assert decode_b64_json(checkpoints(lines)[-1])["index"] == 1
    assert lines[-1] == {"type": "done", "state": {"more": True}}


async def test_batch_resumes_from_cursor(scenario: Scenario) -> None:
    keys = ["a", "b", "c", "d"]
    cursor = encode_batch_cursor(OP, 2, args_fingerprint(keys), {})
    lines = await run(keys, cursor=cursor)
    assert scenario.started == ["c", "d"]
    assert progress(lines) == [(3, 4), (4, 4)]
    assert lines[-1] == {"type": "done"}


async def test_batch_resume_at_end_is_done(scenario: Scenario) -> None:
    keys = ["a", "b"]
    lines = await run(keys, cursor=encode_batch_cursor(OP, 2, args_fingerprint(keys), {}))
    assert scenario.started == []
    assert lines == [{"type": "done"}]


async def test_batch_cursor_bound_to_args(scenario: Scenario) -> None:
    cursor = encode_batch_cursor(OP, 1, args_fingerprint(["a", "b", "c"]), {})
    lines = await run(["a", "c", "b"], cursor=cursor)
    assert lines == [{"type": "error", "code": "bad_request", "message": "invalid cursor", "retryable": False}]
    assert scenario.started == []


def _b64(obj: Any) -> str:
    return base64.urlsafe_b64encode(json.dumps(obj).encode()).decode().rstrip("=")


@pytest.mark.parametrize(
    "tamper",
    [
        lambda c: c[:-2] + "@@",
        lambda c: "!" + c,
        lambda c: _b64({**decode_b64_json(c), "index": 99}),
        lambda c: _b64({**decode_b64_json(c), "index": -1}),
        lambda c: _b64({**decode_b64_json(c), "index": True}),
        lambda c: _b64({**decode_b64_json(c), "op": "other.op"}),
        lambda c: _b64({**decode_b64_json(c), "state": {"paceMs": "2000"}}),
        lambda c: _b64({**decode_b64_json(c), "state": {"paceMs": False}}),
        lambda c: _b64({**decode_b64_json(c), "state": [1]}),
        lambda c: _b64({**decode_b64_json(c), "extra": 1}),
        lambda c: _b64({k: v for k, v in decode_b64_json(c).items() if k != "args"}),
        lambda c: _b64([1, 2]),
    ],
)
async def test_batch_cursor_tampered_rejected(scenario: Scenario, tamper: Callable[[str], str]) -> None:
    keys = ["a", "b", "c"]
    cursor = tamper(encode_batch_cursor(OP, 1, args_fingerprint(keys), {"paceMs": 500}))
    lines = await run(keys, cursor=cursor)
    assert lines == [{"type": "error", "code": "bad_request", "message": "invalid cursor", "retryable": False}]


async def test_batch_state_round_trips(scenario: Scenario) -> None:
    fp = args_fingerprint(["a", "b"])
    start = decode_batch_cursor(encode_batch_cursor(OP, 1, fp, {"paceMs": 2000}), OP, fp)
    assert start == BatchStart(index=1, state={"paceMs": 2000})
    assert decode_batch_cursor(None, OP, fp) == BatchStart(0, {})

    scenario.state = lambda: {"paceMs": 750}
    lines = await run(["a", "b"])
    assert decode_b64_json(checkpoints(lines)[0])["state"] == {"paceMs": 750}


def test_args_fingerprint() -> None:
    fp = args_fingerprint(["a", "b"])
    assert len(fp) == 16
    assert int(fp, 16) >= 0
    assert fp != args_fingerprint(["b", "a"])
    assert fp == args_fingerprint(["a", "b"])


async def test_batch_operror_ends_with_error_after_items(scenario: Scenario) -> None:
    async def work(key: str) -> None:
        if key == "b":
            raise OpError("auth_expired", "Session expired")

    scenario.work = work
    lines = await run(["a", "b", "c"], concurrency=1)
    assert [i["key"] for i in items(lines)] == ["a"]
    assert lines[-1] == {"type": "error", "code": "auth_expired", "message": "Session expired", "retryable": False}
    assert "c" not in scenario.started


async def test_give_up_warns_once() -> None:
    emitted: list[StreamLine] = []

    async def emit(line: StreamLine) -> None:
        emitted.append(line)

    give_up = GiveUp(emit)
    assert give_up.reason is None
    await give_up.trip("throttled", "throttled", "Amazon is throttling requests")
    await give_up.trip("unavailable", "upstream_error", "Amazon is unavailable")
    assert give_up.reason == "throttled"
    assert emitted == [WarningLine(code="throttled", message="Amazon is throttling requests")]


async def test_batch_unit_out_of_budget_is_left_unfinished(scenario: Scenario) -> None:
    """A unit that runs out of budget is not emitted and the checkpoint stops before it: the continuation redoes it.
    No unit starts after it, and the call ends `done` + `more`."""

    async def work(key: str) -> None:
        if key == "b":
            raise OutOfBudget

    scenario.work = work
    lines = await run(["a", "b", "c"], concurrency=1)
    assert [i["key"] for i in items(lines)] == ["a"]
    assert scenario.started == ["a", "b"]
    assert [decode_b64_json(c)["index"] for c in checkpoints(lines)] == [1]
    assert lines[-1] == {"type": "done", "state": {"more": True}}


async def test_batch_out_of_budget_lets_in_flight_units_finish(scenario: Scenario) -> None:
    b_failed = asyncio.Event()

    async def work(key: str) -> None:
        if key == "a":
            await b_failed.wait()
        elif key == "b":
            b_failed.set()
            raise OutOfBudget

    scenario.work = work
    lines = await run(["a", "b", "c"], concurrency=2)
    assert [i["key"] for i in items(lines)] == ["a"]  # a finished after b gave up; c never started
    assert scenario.started == ["a", "b"]
    assert [decode_b64_json(c)["index"] for c in checkpoints(lines)] == [1]
    assert lines[-1] == {"type": "done", "state": {"more": True}}
