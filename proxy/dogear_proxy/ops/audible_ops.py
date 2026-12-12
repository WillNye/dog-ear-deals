"""Audible ops."""

from datetime import UTC, datetime
from typing import Any

from dogear_proxy.contracts import AudibleLibraryArgs, BookQuery, BooksArgs, DoneState, PriceOutcome, WishlistArgs
from dogear_proxy.ops.amazon_common import amazon_session, audible_hosts, require_amazon_locale
from dogear_proxy.ops.batch import args_fingerprint, batch_pacer, decode_batch_cursor, run_paced_batch
from dogear_proxy.ops.common import resume_page_state, stream_pages
from dogear_proxy.ops.registry import op
from dogear_proxy.retailers import GiveUp
from dogear_proxy.retailers.amazon.audible import (
    AudibleLibraryPage,
    audible_library_page,
    audible_wishlist_page,
    search_book,
)
from dogear_proxy.retailers.pacing import AdaptivePacer
from dogear_proxy.stream import DoneLine, OpContext, OpError

AUDIBLE_SEARCH_CONCURRENCY = 10
AUDIBLE_SINCE_VERIFIED = True
"""Whether `/1.0/library` honors `purchased_after`. Verified live on 2026-12-11 with try_op (us): the rule is
0 < since_count < full_count for `since` = 365 days ago, and it held. The count also fell as `since` moved later
(30 days ago: fewer still; now: 0)."""
AUDIBLE_SINCE_OVERLAP_MS = 24 * 60 * 60 * 1000
"""An incremental read asks for purchases after `since` minus this overlap. The live check proves the filter is
applied, not its boundary (inclusive or not, precision, time zone), and a book can show up in the library after a newer
one (same order, pre-orders, gifts, indexing lag). Books in the overlap are replayed, which is harmless; one past the
boundary would stay hidden until the weekly full read, so its deals would keep showing."""


def paged_pacer(ctx: OpContext, state: dict[str, int]) -> AdaptivePacer:
    """A paged read's pacer: unpaced until Amazon throttles, at the pace a cursor carried (`state.paceMs`)."""
    carried = state.get("paceMs")
    return AdaptivePacer(
        ctx.clock, ctx.sleep, ctx.deadline, interval_s=None if carried is None else carried / 1000, min_s=0.0
    )


def pace_state(pacer: AdaptivePacer) -> dict[str, int]:
    return {"paceMs": pacer.interval_ms} if pacer.interval_ms else {}


def purchased_after(since_ms: int) -> str:
    """Epoch milliseconds as UTC ISO 8601 with milliseconds, such as `2025-12-01T00:00:00.000Z`. A time past what a
    date can hold is `bad_request`."""
    try:
        moment = datetime.fromtimestamp(since_ms // 1000, UTC)
    except (OverflowError, OSError, ValueError):
        raise OpError("bad_request", "invalid args") from None
    return moment.strftime("%Y-%m-%dT%H:%M:%S") + f".{since_ms % 1000:03d}Z"


@op("audible.library", version=1, args=AudibleLibraryArgs, provider="amazon", hosts=audible_hosts)
async def audible_library(
    args: AudibleLibraryArgs, tokens: dict[str, Any] | None, ctx: OpContext, cursor: str | None
) -> DoneLine | None:
    """The library. With `since` (and `purchased_after` verified), only purchases after `since` minus
    `AUDIBLE_SINCE_OVERLAP_MS`.

    The final `done.state` holds `incremental` (whether `since` was applied) and `newestPurchaseMs`, the next read's
    `since`: the newest of the `purchase_date`s this invocation read and the applied `since` (so the overlap never
    moves the marker back), else nothing. The marker is exact; the overlap is applied only to the request. A marker
    from a resumed invocation covers only its own pages, so it may be older than the true newest: the next
    incremental read then overlaps more (items are replayed, never skipped).

    A 429/503 backs off on a pacer (unpaced until then) and retries up to 4 times, then fails the read (retryable).
    Checkpoints carry the pace (`state.paceMs`); `done` carries `retryAfterMs` while it is raised."""
    require_amazon_locale(ctx.locale)
    session = await amazon_session(ctx, tokens)
    page, before, state = resume_page_state(cursor, "audible.library")
    pacer = paged_pacer(ctx, state)
    incremental = args.since is not None and AUDIBLE_SINCE_VERIFIED
    after = (
        purchased_after(max(0, args.since - AUDIBLE_SINCE_OVERLAP_MS))
        if incremental and args.since is not None
        else None
    )
    newest: list[int] = []

    async def fetch(page: int) -> AudibleLibraryPage:
        result = await audible_library_page(session, pacer, page, after)
        if result.newest_purchase_ms is not None:
            newest.append(result.newest_purchase_ms)
        return result

    def final_state(_: int) -> dict[str, Any]:
        applied = [args.since] if incremental and args.since is not None else []
        return DoneState(incremental=incremental, newest_purchase_ms=max([*newest, *applied], default=None)).wire()

    await session.start()
    done = await stream_pages(ctx, "audible.library", (page, before), fetch, final_state, lambda: pace_state(pacer))
    return done.model_copy(update={"retry_after_ms": pacer.retry_after_ms()})


@op("audible.wishlist", version=1, args=WishlistArgs, provider="amazon", hosts=audible_hosts)
async def audible_wishlist(
    args: WishlistArgs, tokens: dict[str, Any] | None, ctx: OpContext, cursor: str | None
) -> DoneLine | None:
    """The wishlist, 50 per page. Throttling backs off as for the library."""
    require_amazon_locale(ctx.locale)
    session = await amazon_session(ctx, tokens)
    page, before, state = resume_page_state(cursor, "audible.wishlist", first=0)
    pacer = paged_pacer(ctx, state)
    await session.start()
    done = await stream_pages(
        ctx,
        "audible.wishlist",
        (page, before),
        lambda at: audible_wishlist_page(session, pacer, at),
        cursor_state=lambda: pace_state(pacer),
    )
    return done.model_copy(update={"retry_after_ms": pacer.retry_after_ms()})


@op("audible.search", version=1, args=BooksArgs, provider="amazon", hosts=audible_hosts)
async def audible_search(
    args: BooksArgs, tokens: dict[str, Any] | None, ctx: OpContext, cursor: str | None
) -> DoneLine | None:
    """One `PriceOutcome` per book. The cursor carries the pace (`state.paceMs`), so a continuation keeps it; `done`
    carries `retryAfterMs` when throttling raised the pace. A paced wait that would pass the budget ends the call
    with `done`+`more`: the client resumes from the last checkpoint."""
    require_amazon_locale(ctx.locale)
    session = await amazon_session(ctx, tokens)
    keys = [book.key for book in args.books]
    start = decode_batch_cursor(cursor, "audible.search", args_fingerprint(keys))
    pacer = batch_pacer(ctx, start)
    give_up = GiveUp(ctx.emit)
    await session.start()

    async def work(book: BookQuery) -> PriceOutcome:
        return await search_book(session, pacer, give_up, ctx.locale, book)

    return await run_paced_batch(
        ctx, "audible.search", args.books, keys, work, concurrency=AUDIBLE_SEARCH_CONCURRENCY, start=start, pacer=pacer
    )
