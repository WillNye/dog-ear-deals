"""Amazon session refresh generations and the adaptive pacer under concurrency."""

import asyncio

import pytest
import respx
from op_helpers import AMAZON_TOKENS, FakeTime

from dogear_proxy.http_client import HttpClient
from dogear_proxy.retailers.amazon.session import AmazonSession
from dogear_proxy.retailers.pacing import PACE_MAX_S, PACE_MIN_S, AdaptivePacer
from dogear_proxy.schemas import AmazonTokens
from dogear_proxy.stream import OpError, OutOfBudget

TOKEN_URL = "https://api.amazon.com/auth/token"


def session(refreshed: list[AmazonTokens]) -> AmazonSession:
    async def on_refresh(fresh: AmazonTokens) -> None:
        await asyncio.sleep(0)  # let the other caller run while the refresh is being handed out
        refreshed.append(fresh)

    return AmazonSession(
        HttpClient(frozenset({"api.amazon.com"})), AmazonTokens.model_validate(AMAZON_TOKENS), on_refresh
    )


@respx.mock
async def test_concurrent_rejections_refresh_once() -> None:
    route = respx.post(TOKEN_URL).respond(200, json={"access_token": "Atna|FAKE-NEW", "expires_in": 3600})
    refreshed: list[AmazonTokens] = []
    s = session(refreshed)
    assert s.generation == 0
    await asyncio.gather(s.refresh_after_rejection(401, 0), s.refresh_after_rejection(401, 0))
    assert route.call_count == 1
    assert len(refreshed) == 1
    assert s.generation == 1
    assert s.tokens.access_token == "Atna|FAKE-NEW"


@respx.mock
async def test_rejection_after_refresh_is_auth_expired() -> None:
    route = respx.post(TOKEN_URL).respond(200, json={"access_token": "Atna|FAKE-NEW", "expires_in": 3600})
    s = session([])
    await s.refresh_after_rejection(401, 0)
    with pytest.raises(OpError) as excinfo:
        await s.refresh_after_rejection(401, 1)
    assert (excinfo.value.code, excinfo.value.upstream_status) == ("auth_expired", 401)
    assert route.call_count == 1


@respx.mock
async def test_start_refresh_counts_as_the_one_refresh() -> None:
    respx.post(TOKEN_URL).respond(200, json={"access_token": "Atna|FAKE-NEW", "expires_in": 3600})
    s = AmazonSession(
        HttpClient(frozenset({"api.amazon.com"})),
        AmazonTokens.model_validate({**AMAZON_TOKENS, "accessTokenExpiresMs": 0}),
        lambda fresh: asyncio.sleep(0),
    )
    await s.start()
    assert s.generation == 1
    with pytest.raises(OpError):
        await s.refresh_after_rejection(403, 1)


class YieldingTime(FakeTime):
    """A sleep that yields to other tasks, then wakes at its own start time + seconds."""

    async def sleep(self, seconds: float) -> None:
        self.sleeps.append(seconds)
        wake_at = self.now + seconds
        await asyncio.sleep(0)
        self.now = max(self.now, wake_at)


async def test_pacer_spaces_concurrent_starts() -> None:
    time = YieldingTime()
    pacer = AdaptivePacer(time.clock, time.sleep)
    starts: list[float] = []

    async def request() -> None:
        await pacer.wait_for_slot()
        starts.append(time.now)

    await asyncio.gather(request(), request(), request())
    assert time.sleeps == [0.5, 0.5]
    assert starts == [0.0, 0.5, 1.0]


def test_pacer_seed_is_clamped() -> None:
    time = FakeTime()
    assert AdaptivePacer(time.clock, time.sleep, interval_s=0.1).interval == PACE_MIN_S == 0.5
    assert AdaptivePacer(time.clock, time.sleep, interval_s=60.0).interval == PACE_MAX_S == 16.0
    assert AdaptivePacer(time.clock, time.sleep, interval_s=60.0).interval_ms == 16_000
    assert AdaptivePacer(time.clock, time.sleep, interval_s=2.0).interval_ms == 2000


def test_retry_after_ms() -> None:
    time = FakeTime()
    pacer = AdaptivePacer(time.clock, time.sleep)
    assert pacer.interval_ms == 500
    assert pacer.retry_after_ms() is None
    pacer.throttled()
    assert pacer.retry_after_ms() == 1000


@respx.mock
async def test_new_tokens_are_used_only_after_the_tokens_line_is_out() -> None:
    """While the refresh is being emitted, concurrent requests still sign with the old tokens: the browser stores the
    new ones before any request uses them."""
    respx.post(TOKEN_URL).respond(200, json={"access_token": "Atna|FAKE-NEW", "expires_in": 3600})
    seen_during_emit: list[str] = []
    s: AmazonSession

    async def on_refresh(fresh: AmazonTokens) -> None:
        await asyncio.sleep(0)
        seen_during_emit.append(s.tokens.access_token)

    s = AmazonSession(HttpClient(frozenset({"api.amazon.com"})), AmazonTokens.model_validate(AMAZON_TOKENS), on_refresh)
    old = s.tokens.access_token
    await s.refresh_after_rejection(401, 0)
    assert seen_during_emit == [old]
    assert (s.tokens.access_token, s.generation) == ("Atna|FAKE-NEW", 1)


async def test_pacer_wait_past_the_deadline_is_out_of_budget() -> None:
    time = FakeTime()
    pacer = AdaptivePacer(time.clock, time.sleep, deadline=10.0, interval_s=16.0)
    await pacer.wait_for_slot()
    with pytest.raises(OutOfBudget):
        await pacer.wait_for_slot()
    assert time.sleeps == []
