"""The batch runner: one op call works through a list of units (books, ASINs, ISBNs) with bounded concurrency.

Items stream as units finish, in completion order. A checkpoint covers only the contiguous prefix of finished units,
so resuming never skips a unit; units finished beyond the prefix are replayed after a resume (their items carry the
same keys). The cursor is bound to the request's keys by a fingerprint: a cursor sent with a different list is
rejected rather than silently skipping books. It also carries a small integer state (such as `paceMs`) so pacing
survives a continuation.
"""

import asyncio
import hashlib
from collections.abc import Awaitable, Callable, Mapping, Sequence
from dataclasses import dataclass, field

from dogear_proxy.ops.common import b64_json_decode, b64_json_encode
from dogear_proxy.retailers.pacing import PACE_MIN_S, AdaptivePacer
from dogear_proxy.schemas import CamelModel
from dogear_proxy.stream import CheckpointLine, DoneLine, ItemLine, OpContext, OpError, OutOfBudget, ProgressLine


@dataclass(frozen=True)
class BatchStart:
    """Where a call starts: the index of the first unit not yet covered by a checkpoint, and the cursor's state."""

    index: int
    state: dict[str, int] = field(default_factory=dict)


def _invalid_cursor() -> OpError:
    return OpError("bad_request", "invalid cursor")


def args_fingerprint(keys: Sequence[str]) -> str:
    """The first 16 hex characters of sha256 over the keys joined by newlines (keys never contain one)."""
    return hashlib.sha256("\n".join(keys).encode()).hexdigest()[:16]


def encode_batch_cursor(op_name: str, index: int, fingerprint: str, state: Mapping[str, int]) -> str:
    return b64_json_encode({"op": op_name, "index": index, "args": fingerprint, "state": dict(state)})


def _is_int(value: object) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


def decode_batch_cursor(cursor: str | None, op_name: str, fingerprint: str) -> BatchStart:
    """None starts at unit 0. A cursor for another op or another key list, a negative index or a state that is not
    a map of integers is `bad_request` "invalid cursor". (`run_batch` rejects an index past the last unit.)"""
    if cursor is None:
        return BatchStart(0, {})
    data = b64_json_decode(cursor)
    if set(data) != {"op", "index", "args", "state"} or data["op"] != op_name or data["args"] != fingerprint:
        raise _invalid_cursor()
    index, state = data["index"], data["state"]
    if not _is_int(index) or index < 0:
        raise _invalid_cursor()
    if not isinstance(state, dict) or not all(_is_int(v) for v in state.values()):
        raise _invalid_cursor()
    return BatchStart(index, dict(state))


async def run_batch[U](
    ctx: OpContext,
    op_name: str,
    units: Sequence[U],
    keys: Sequence[str],
    work: Callable[[U], Awaitable[CamelModel]],
    *,
    concurrency: int,
    start: BatchStart,
    state: Callable[[], Mapping[str, int]] = dict,
) -> DoneLine:
    """Run `work` over `units[start.index:]`, at most `concurrency` at a time, starting them in order.

    Each result is emitted as an `item` (dumped by alias) followed by `progress` (done = units finished overall,
    total = len(units)). Each time the contiguous finished prefix grows, a `checkpoint` is emitted with the new prefix
    and `state()`. Once `ctx.should_yield()`, no new unit starts (but every call starts at least one, so a slow
    resume still makes progress); in-flight units finish. A unit whose `work` raises `OutOfBudget` is left unfinished:
    it is not emitted, no unit starts after it, and the checkpoint never passes it, so the continuation redoes it.
    Returns `DoneLine()` when every unit is done, else `DoneLine(state={"more": True})`. Any other exception from
    `work` cancels the rest and ends the op (an `OpError` keeps its code). `keys` identify the units for the cursor
    fingerprint."""
    if start.index > len(units):
        raise _invalid_cursor()
    fingerprint = args_fingerprint(keys)
    total = len(units)
    finished: set[int] = set()
    results: asyncio.Queue[tuple[int, CamelModel | None]] = asyncio.Queue()
    next_index = prefix = start.index
    started = in_flight = completed = 0
    out_of_budget = False

    async def run_unit(index: int) -> None:
        try:
            result: CamelModel | None = await work(units[index])
        except OutOfBudget:
            result = None
        await results.put((index, result))

    def may_start() -> bool:
        return started == 0 or not (out_of_budget or ctx.should_yield())

    async with asyncio.TaskGroup() as group:
        while True:
            while next_index < total and in_flight < max(1, concurrency) and may_start():
                group.create_task(run_unit(next_index))
                next_index += 1
                in_flight += 1
                started += 1
            if in_flight == 0:
                break
            index, result = await results.get()
            in_flight -= 1
            if result is None:
                out_of_budget = True
                continue
            completed += 1
            finished.add(index)
            await ctx.emit(ItemLine(data=result.model_dump(by_alias=True)))
            await ctx.emit(ProgressLine(done=start.index + completed, total=total))
            if index == prefix:
                while prefix in finished:
                    finished.discard(prefix)
                    prefix += 1
                await ctx.emit(CheckpointLine(cursor=encode_batch_cursor(op_name, prefix, fingerprint, state())))
    return DoneLine() if prefix == total else DoneLine(state={"more": True})


def batch_pacer(ctx: OpContext, start: BatchStart, *, min_s: float = PACE_MIN_S) -> AdaptivePacer:
    """The batch's pacer, at the pace the cursor carried over from the previous call (`state.paceMs`). `min_s` is the
    unthrottled spacing: Amazon's default, 0 for a retailer paced only once it throttles."""
    carried = start.state.get("paceMs")
    return AdaptivePacer(
        ctx.clock, ctx.sleep, ctx.deadline, interval_s=None if carried is None else carried / 1000, min_s=min_s
    )


async def run_paced_batch[U](
    ctx: OpContext,
    op_name: str,
    units: Sequence[U],
    keys: Sequence[str],
    work: Callable[[U], Awaitable[CamelModel]],
    *,
    concurrency: int,
    start: BatchStart,
    pacer: AdaptivePacer,
    state: Callable[[], Mapping[str, int]] = dict,
) -> DoneLine:
    """`run_batch` with the pace in the cursor (`state.paceMs`, beside `state()`) and `retryAfterMs` on `done` when
    throttling raised the pace. A unit whose paced wait would pass the deadline is left unfinished
    (`stream.OutOfBudget`) and the call ends with `done` + `more`: the client resumes from the last checkpoint, which
    never passes that unit."""
    done = await run_batch(
        ctx, op_name, units, keys, work, concurrency=concurrency, start=start,
        state=lambda: {**state(), "paceMs": pacer.interval_ms},
    )  # fmt: skip
    return done.model_copy(update={"retry_after_ms": pacer.retry_after_ms()})
