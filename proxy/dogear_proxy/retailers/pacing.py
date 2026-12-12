"""Throttle handling shared by every retailer: an adaptive pacer for request starts, and `paced_send`, which retries
a throttled request on it and gives the whole batch up after `PACE_ATTEMPTS` (one warning; `done.retryAfterMs` comes
from the pacer).

Amazon's clients start paced (kindle.py:12-18, commit 1bb8a2b: starts at least 0.5 s apart). The other retailers start
unpaced (`min_s=0`): requests go out at once until a throttle, after which starts are spaced from `THROTTLE_START_S`,
doubling on each throttle up to `PACE_MAX_S` and easing back ×0.9 on each success."""

import asyncio
import math
from collections.abc import Awaitable, Callable

import httpx

from dogear_proxy.retailers import GiveUp
from dogear_proxy.stream import OutOfBudget

PACE_MIN_S = 0.5
PACE_MAX_S = 16.0
PACE_ATTEMPTS = 4
THROTTLE_START_S = 2 * PACE_MIN_S
"""The interval after a throttle, at the least (Amazon's 0.5 s doubled; an unpaced pacer jumps from 0 to it)."""
UNPACED_SNAP_S = 0.05
"""An unpaced pacer easing back below this is unpaced again."""
THROTTLE_STATUSES = frozenset({429})


class AdaptivePacer:
    """Spaces request starts (kindle.py `_wait_for_request_slot`); the interval adapts to throttling. Concurrent
    callers queue for slots, so their starts are spaced too. `interval_s` seeds the interval (a cursor's `paceMs` /
    1000, so a continuation keeps the pace), clamped to [`min_s`, PACE_MAX_S]. `min_s` is the unthrottled spacing:
    Amazon's PACE_MIN_S, or 0 for a retailer that is paced only once it throttles."""

    def __init__(
        self,
        clock: Callable[[], float],
        sleep: Callable[[float], Awaitable[None]],
        deadline: float = math.inf,
        interval_s: float | None = None,
        *,
        min_s: float = PACE_MIN_S,
    ) -> None:
        self._clock = clock
        self._sleep = sleep
        self._deadline = deadline
        self.min_s = min_s
        self.interval = min(max(min_s if interval_s is None else interval_s, min_s), PACE_MAX_S)
        self._next_at: float | None = None
        self._slowed_at: float | None = None
        self.slowdowns = 0
        """Slow-downs since the last success: `paced_send` gives the batch up at `PACE_ATTEMPTS`."""
        self._lock = asyncio.Lock()

    def now(self) -> float:
        return self._clock()

    @property
    def interval_ms(self) -> int:
        return round(self.interval * 1000)

    def retry_after_ms(self) -> int | None:
        """The current interval when throttling has raised it above the minimum (for `done.retryAfterMs`)."""
        return self.interval_ms if self.interval > self.min_s else None

    async def wait_for_slot(self) -> None:
        """Wait for the next request slot. A wait that would end past the op's deadline is not started: it raises
        `OutOfBudget`, so the op ends with `done` + `more` and the client resumes from its last checkpoint."""
        async with self._lock:
            if self._next_at is not None:
                delay = self._next_at - self._clock()
                if delay > 0:
                    if self._clock() + delay > self._deadline:
                        raise OutOfBudget
                    await self._sleep(delay)
            self._next_at = self._clock() + self.interval

    def throttled(self, sent_at: float | None = None) -> None:
        """A throttled response: double the interval and push the next slot back. A request sent before the last
        slow-down (`sent_at` no later than it) was part of the burst that caused it: it pushes the next slot back
        but doesn't slow the pace again, so ten concurrent 429s count as one."""
        now = self._clock()
        if sent_at is None or self._slowed_at is None or sent_at > self._slowed_at:
            self.interval = min(max(self.interval * 2, THROTTLE_START_S), PACE_MAX_S)
            self._slowed_at = now
            self.slowdowns += 1
        self._next_at = now + self.interval

    def succeeded(self) -> None:
        self.slowdowns = 0
        self.interval = max(self.interval * 0.9, self.min_s)
        if self.interval < UNPACED_SNAP_S:
            self.interval = self.min_s


async def paced_send(
    pacer: AdaptivePacer,
    give_up: GiveUp,
    send: Callable[[], Awaitable[httpx.Response]],
    message: str,
    *,
    throttled: frozenset[int] = THROTTLE_STATUSES,
) -> httpx.Response | None:
    """Send one request of a batch unit on the pacer's slots. A response in `throttled` slows the pacer and is
    retried. Once this unit has sent `PACE_ATTEMPTS` times, or the pacer has slowed down `PACE_ATTEMPTS` times
    without a success in between, the batch gives up (`give_up` trips with reason `throttled` and one warning
    carrying `message`, fixed text). Returns None once the batch has given up, also when another unit
    tripped it meanwhile: the unit is then `skip` with `give_up.reason`, without a request. Any other response is
    returned (a success eases the pace). Raises `OutOfBudget` when the next slot lies past the deadline; whatever
    `send` raises propagates."""
    for _ in range(PACE_ATTEMPTS):
        if give_up.reason is not None:
            return None
        await pacer.wait_for_slot()
        if give_up.reason is not None:  # tripped by another unit while this one waited
            return None
        sent_at = pacer.now()
        resp = await send()
        if resp.status_code not in throttled:
            if resp.is_success:
                pacer.succeeded()
            return resp
        pacer.throttled(sent_at)
        if pacer.slowdowns >= PACE_ATTEMPTS:
            break
    await give_up.trip("throttled", "throttled", message)
    return None
