"""Kindle ops: the library (optionally incremental), ASIN search and prices."""

from typing import Any

from dogear_proxy.contracts import (
    BookQuery,
    BooksArgs,
    DoneState,
    KindleLibraryArgs,
    KindlePriceArgs,
    OutcomeReason,
    PriceOutcome,
)
from dogear_proxy.ops.amazon_common import (
    amazon_domain,
    amazon_session,
    kindle_library_hosts,
    require_amazon_locale,
)
from dogear_proxy.ops.batch import args_fingerprint, batch_pacer, decode_batch_cursor, run_paced_batch
from dogear_proxy.ops.common import resume_token_state, stream_pages
from dogear_proxy.ops.registry import op
from dogear_proxy.retailers import GiveUp, LibraryPage
from dogear_proxy.retailers.amazon.kindle import (
    ASIN,
    OfferCache,
    OfferUnavailable,
    apply_offer,
    fetch_single_offer,
    find_asin,
    kindle_library_page,
    kindle_store_host,
)
from dogear_proxy.retailers.pacing import AdaptivePacer
from dogear_proxy.schemas import CamelModel, LibraryItem, Locale
from dogear_proxy.stream import DoneLine, OpContext, OpError

FIND_ASINS_CONCURRENCY = 3  # the source's Kindle max_concurrency; Amazon throttles bursts
PRICE_CONCURRENCY = 3


def kindle_store_hosts(locale: Locale) -> frozenset[str]:
    """The Kindle store (KWS search, offers) and Amazon's token endpoint for the locale's domain."""
    domain = amazon_domain(locale)
    return frozenset() if domain is None else frozenset({kindle_store_host(domain), f"api.amazon.{domain}"})


# --- kindle.library ------------------------------------------------------------------------------------------------


def _split_position(position: str) -> tuple[str, str]:
    """A `kindle.library` cursor position is `<newest ASIN>:<upstream token>` (the ASIN may be empty), so the newest
    ASIN of the read survives a resume. A plain upstream token (no `:`) has no newest ASIN."""
    if ":" not in position:  # also the first page's empty position
        return "", position
    newest, token = position.split(":", 1)
    if (newest and not ASIN.fullmatch(newest)) or not token:
        raise OpError("bad_request", "invalid cursor")
    return newest, token


@op("kindle.library", version=1, args=KindleLibraryArgs, provider="amazon", hosts=kindle_library_hosts)
async def kindle_library(
    args: KindleLibraryArgs, tokens: dict[str, Any] | None, ctx: OpContext, cursor: str | None
) -> DoneLine | None:
    """The Kindle library, newest purchase first (`sortType=acquisition_desc`). With `since` (the newest ASIN already
    stored) the read stops after the page that holds that ASIN; that whole page is emitted, as cheap insurance against
    any reordering (no extra request; the client dedupes by ASIN, and weekly full syncs catch the rest).
    `done.state`: `incremental` (whether `since` was reached) and `newestAsin`
    (the first ASIN of the read: the next call's `since`; absent when no item has a valid one). A paced wait that
    would pass the deadline ends the call with `done` + `more`: the client resumes from the last checkpoint, which
    carries the pace (`state.paceMs`) so the continuation keeps it."""
    require_amazon_locale(ctx.locale)
    session = await amazon_session(ctx, tokens)
    position, before, state = resume_token_state(cursor, "kindle.library")
    _split_position(position)  # a bad cursor fails before any request
    await session.start()  # the access token rides in Kindle's Cookie header
    carried = state.get("paceMs")
    pacer = AdaptivePacer(ctx.clock, ctx.sleep, ctx.deadline, interval_s=None if carried is None else carried / 1000)
    newest = ""
    reached = False

    async def fetch(at: str) -> LibraryPage[str]:
        nonlocal newest, reached
        carried, token = _split_position(at)
        page = await kindle_library_page(session, pacer, token)
        kept = list(page.items)
        page_asins = [item.ebook_asin if isinstance(item, LibraryItem) else None for item in kept]
        # The library is read newest first: the first page's first ASIN is the newest. Later pages carry it along.
        newest = next((a for a in page_asins if a and ASIN.fullmatch(a)), "") if not token else carried
        if args.since is not None and args.since in page_asins:
            reached = True
            return LibraryPage(items=kept, next="", more=False, total=page.total)
        following = f"{newest}:{page.next}" if page.more else ""
        return LibraryPage(items=kept, next=following, more=page.more, total=page.total)

    def final_state(_: str) -> dict[str, Any]:
        return DoneState(incremental=reached, newest_asin=newest or None).wire()

    def cursor_state() -> dict[str, int]:
        return {"paceMs": pacer.interval_ms}

    done = await stream_pages(ctx, "kindle.library", (position, before), fetch, final_state, cursor_state)
    return done.model_copy(update={"retry_after_ms": pacer.retry_after_ms()})


# --- kindle.findAsins ----------------------------------------------------------------------------------------------


@op("kindle.findAsins", version=1, args=BooksArgs, provider="amazon", hosts=kindle_store_hosts)
async def kindle_find_asins(
    args: BooksArgs, tokens: dict[str, Any] | None, ctx: OpContext, cursor: str | None
) -> DoneLine | None:
    """Each book's Kindle ASIN (and cover), from a KWS search per book; three at a time, paced."""
    require_amazon_locale(ctx.locale)
    session = await amazon_session(ctx, tokens)
    keys = [book.key for book in args.books]
    start = decode_batch_cursor(cursor, "kindle.findAsins", args_fingerprint(keys))
    pacer = batch_pacer(ctx, start)
    give_up = GiveUp(ctx.emit)
    await session.start()

    async def work(book: BookQuery) -> CamelModel:
        return await find_asin(session, pacer, give_up, ctx.locale, book)

    return await run_paced_batch(
        ctx, "kindle.findAsins", args.books, keys, work, concurrency=FIND_ASINS_CONCURRENCY, start=start, pacer=pacer
    )


# --- kindle.price --------------------------------------------------------------------------------------------------


@op("kindle.price", version=1, args=KindlePriceArgs, provider="amazon", hosts=kindle_store_hosts)
async def kindle_price(
    args: KindlePriceArgs, tokens: dict[str, Any] | None, ctx: OpContext, cursor: str | None
) -> DoneLine | None:
    """Each ASIN's Kindle price, from batched offers requests (100 ASINs each) with a single-ASIN fallback for an
    ASIN missing from its batch's response, as in the source (a returned resource without actions is `no_offer`);
    three at a time, paced. Keys are the ASINs, in args order."""
    require_amazon_locale(ctx.locale)
    session = await amazon_session(ctx, tokens)
    start = decode_batch_cursor(cursor, "kindle.price", args_fingerprint(args.asins))
    pacer = batch_pacer(ctx, start)
    give_up = GiveUp(ctx.emit)
    await session.start()
    cache = OfferCache(session, pacer, give_up, args.asins, start.index)

    def skip(asin: str, reason: OutcomeReason) -> PriceOutcome:
        return PriceOutcome(key=asin, retailer="kindle", format="ebook", status="skip", reason=reason)

    async def work(asin: str) -> CamelModel:
        resource = await cache.get(asin)
        if resource is None:  # missing from its batch (or the batch failed): the source's single-ASIN fallback
            try:
                resource = await fetch_single_offer(session, pacer, give_up, ctx.sleep, asin)
            except OfferUnavailable:
                return skip(asin, "unavailable")
            if resource is None:
                return skip(asin, give_up.reason or "no_offer")
        return apply_offer(asin, resource, ctx.locale)

    return await run_paced_batch(
        ctx, "kindle.price", args.asins, args.asins, work, concurrency=PRICE_CONCURRENCY, start=start, pacer=pacer
    )
