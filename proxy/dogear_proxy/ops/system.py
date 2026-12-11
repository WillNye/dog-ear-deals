"""Diagnostic ops."""

import asyncio
from typing import Any

from pydantic import Field

from dogear_proxy.ops.registry import op
from dogear_proxy.schemas import OpArgs
from dogear_proxy.stream import CheckpointLine, DoneLine, ItemLine, OpContext, OpError


class PingArgs(OpArgs):
    count: int = Field(ge=0, le=20)
    delay_ms: int = Field(default=0, ge=0, le=30_000)


@op("system.ping", version=1, args=PingArgs, provider=None, hosts=lambda _locale: frozenset())
async def ping(args: PingArgs, tokens: dict[str, Any] | None, ctx: OpContext, cursor: str | None) -> DoneLine | None:
    """Emit `count` items `{"n": i}`, sleeping `delay_ms` before each. Proves streaming end to end."""
    start = _parse_cursor(cursor, args.count)
    for i in range(start, args.count):
        if ctx.should_yield():
            await ctx.emit(CheckpointLine(cursor=str(i)))
            return DoneLine()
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
