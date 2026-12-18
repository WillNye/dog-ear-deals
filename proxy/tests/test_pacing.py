"""The shared throttle handling (dogear_proxy/retailers/pacing.py): the adaptive pacer without a minimum spacing, and
`paced_send`, which retries a throttled request on the pacer and gives the batch up after `PACE_ATTEMPTS`."""

import asyncio

import httpx
import pytest
from op_helpers import FakeTime

from dogear_proxy.retailers import GiveUp
from dogear_proxy.retailers.pacing import (
    PACE_ATTEMPTS,
    PACE_MAX_S,
    THROTTLE_START_S,
    AdaptivePacer,
    paced_send,
)
from dogear_proxy.stream import OutOfBudget, StreamLine, WarningLine


def unpaced(time: FakeTime, **kwargs: float) -> AdaptivePacer:
    return AdaptivePacer(time.clock, time.sleep, min_s=0.0, **kwargs)


async def test_unpaced_pacer_never_waits_until_throttled() -> None:
    time = FakeTime()
    pacer = unpaced(time)
    for _ in range(5):
        await pacer.wait_for_slot()
    assert time.sleeps == []
    assert (pacer.interval_ms, pacer.retry_after_ms()) == (0, None)


async def test_unpaced_pacer_backs_off_from_the_first_throttle() -> None:
    time = FakeTime()
    pacer = unpaced(time)
    await pacer.wait_for_slot()
    pacer.throttled()
    assert pacer.interval == THROTTLE_START_S == 1.0
    assert pacer.retry_after_ms() == 1000
    await pacer.wait_for_slot()
    assert time.sleeps == [1.0]
    for _ in range(10):
        pacer.throttled()
    assert pacer.interval == PACE_MAX_S


def test_unpaced_pacer_eases_back_to_no_spacing() -> None:
    time = FakeTime()
    pacer = unpaced(time)
    pacer.throttled()
    for _ in range(100):
        pacer.succeeded()
    assert (pacer.interval, pacer.retry_after_ms()) == (0.0, None)


def test_unpaced_pacer_seed_is_clamped() -> None:
    time = FakeTime()
    assert unpaced(time, interval_s=0.0).interval == 0.0
    assert unpaced(time, interval_s=2.0).interval_ms == 2000
    assert unpaced(time, interval_s=60.0).interval == PACE_MAX_S


class Upstream:
    """Answers each send with the next status in `statuses`, repeating the final status once they run out."""

    def __init__(self, *statuses: int) -> None:
        self.statuses = list(statuses)
        self.sent = 0

    async def send(self) -> httpx.Response:
        status = self.statuses[min(self.sent, len(self.statuses) - 1)]
        self.sent += 1
        await asyncio.sleep(0)  # in flight: concurrent units send before any answer is read
        return httpx.Response(status)


def give_up() -> tuple[GiveUp, list[StreamLine]]:
    emitted: list[StreamLine] = []

    async def emit(line: StreamLine) -> None:
        emitted.append(line)

    return GiveUp(emit), emitted


async def test_paced_send_retries_a_throttled_request() -> None:
    time = FakeTime()
    pacer = unpaced(time)
    gate, emitted = give_up()
    upstream = Upstream(429, 429, 200)
    resp = await paced_send(pacer, gate, upstream.send, "X is throttling requests")
    assert resp is not None and resp.status_code == 200
    assert upstream.sent == 3
    assert time.sleeps == [1.0, 2.0]
    assert gate.reason is None and emitted == []


async def test_paced_send_gives_the_batch_up_after_the_last_attempt() -> None:
    time = FakeTime()
    pacer = unpaced(time)
    gate, emitted = give_up()
    upstream = Upstream(429)
    assert await paced_send(pacer, gate, upstream.send, "X is throttling requests") is None
    assert upstream.sent == PACE_ATTEMPTS
    assert gate.reason == "throttled"
    assert emitted == [WarningLine(code="throttled", message="X is throttling requests")]
    assert await paced_send(pacer, gate, upstream.send, "X is throttling requests") is None
    assert upstream.sent == PACE_ATTEMPTS  # given up: no further request
    assert len(emitted) == 1


async def test_paced_send_passes_other_statuses_through() -> None:
    time = FakeTime()
    gate, _ = give_up()
    for status in (200, 404, 500, 503):
        resp = await paced_send(unpaced(time), gate, Upstream(status).send, "X")
        assert resp is not None and resp.status_code == status
    resp = await paced_send(unpaced(time), gate, Upstream(503, 200).send, "X", throttled=frozenset({429, 503}))
    assert resp is not None and resp.status_code == 200


async def test_paced_send_wait_past_the_deadline_is_out_of_budget() -> None:
    time = FakeTime()
    pacer = AdaptivePacer(time.clock, time.sleep, deadline=0.5, min_s=0.0)
    gate, _ = give_up()
    with pytest.raises(OutOfBudget):
        await paced_send(pacer, gate, Upstream(429).send, "X")


async def test_paced_send_concurrent_give_up_warns_once() -> None:
    time = FakeTime()
    pacer = unpaced(time)
    gate, emitted = give_up()
    upstream = Upstream(429)
    results = await asyncio.gather(*(paced_send(pacer, gate, upstream.send, "X") for _ in range(5)))
    assert results == [None] * 5
    assert len(emitted) == 1
    # Each wave of five concurrent 429s slows the pace once, not five times (else the first burst alone would push
    # it to the 16 s maximum): the waves are spaced 1, 2 and 4 s apart, and the fourth slow-down gives up.
    assert upstream.sent == 5 * PACE_ATTEMPTS
    assert time.sleeps == [1.0] * 5 + [2.0] * 5 + [4.0] * 5
    assert pacer.interval == 8.0


async def test_paced_send_success_resets_the_slowdown_count() -> None:
    time = FakeTime()
    pacer = unpaced(time)
    gate, _ = give_up()
    for _ in range(3):
        resp = await paced_send(pacer, gate, Upstream(429, 429, 429, 200).send, "X")
        assert resp is not None and resp.status_code == 200
        assert pacer.slowdowns == 0
    assert gate.reason is None
