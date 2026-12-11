"""Diagnostic ops."""

import asyncio
from typing import Any

from pydantic import Field, model_validator

from dogear_proxy.ops.registry import op
from dogear_proxy.schemas import OpArgs
from dogear_proxy.stream import CheckpointLine, DoneLine, ItemLine, OpContext, OpError

# Total sleep allowed per call. Enough for the 120 s stream check; keeps ping from pinning a Lambda for ~300 s.
PING_MAX_TOTAL_MS = 120_000


class PingArgs(OpArgs):
    count: int = Field(ge=0, le=20)
    delay_ms: int = Field(default=0, ge=0, le=30_000)

    @model_validator(mode="after")
    def _cap_total_duration(self) -> "PingArgs":
        if self.count * self.delay_ms > PING_MAX_TOTAL_MS:
            raise ValueError("count * delay_ms exceeds the cap")
        return self


@op("system.ping", version=1, args=PingArgs, provider=None, hosts=lambda _locale: frozenset())
async def ping(args: PingArgs, tokens: dict[str, Any] | None, ctx: OpContext, cursor: str | None) -> DoneLine | None:
    """Emit `count` items `{"n": i}`, sleeping `delay_ms` before each. Proves streaming end to end."""
    start = _parse_cursor(cursor, args.count)
    for i in range(start, args.count):
        if ctx.should_yield():
            await ctx.emit(CheckpointLine(cursor=str(i)))
            return DoneLine(state={"more": True})
        if args.delay_ms:
            await asyncio.sleep(args.delay_ms / 1000)
        await ctx.emit(ItemLine(data={"n": i}))
    return None


def _parse_cursor(cursor: str | None, count: int) -> int:
    if cursor is None:
        return 0
    if not cursor.isdigit() or int(cursor) > count:
        raise OpError("bad_request", "invalid cursor")
    return int(cursor)
