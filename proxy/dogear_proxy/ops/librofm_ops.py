"""Libro.fm ops."""

from typing import Any

from dogear_proxy.contracts import (
    BookQuery,
    BooksArgs,
    DoneState,
    LibroPriceArgs,
    MatchOutcome,
    PriceOutcome,
    WishlistArgs,
)
from dogear_proxy.ops.batch import args_fingerprint, batch_pacer, decode_batch_cursor, run_batch, run_paced_batch
from dogear_proxy.ops.common import LibraryArgs, parse_tokens, resume_page, stream_pages
from dogear_proxy.ops.registry import op
from dogear_proxy.retailers import GiveUp, librofm
from dogear_proxy.schemas import LibroTokens, Locale
from dogear_proxy.stream import DoneLine, OpContext, OpError

LIBRO_CONCURRENCY = 10
LIBRO_PRICE_LOCALES: frozenset[Locale] = frozenset({"us", "ca", "uk", "au"})
"""Where Libro.fm sells (spec §6.7). Its prices are bare numbers read in the region's currency, so pricing for any
other locale would label them wrongly (33.07 as 33 JPY)."""


def libro_hosts(locale: Locale) -> frozenset[str]:
    return frozenset({librofm.LIBRO_HOST})


@op("librofm.library", version=1, args=LibraryArgs, provider="librofm", hosts=libro_hosts)
async def librofm_library(
    args: LibraryArgs, tokens: dict[str, Any] | None, ctx: OpContext, cursor: str | None
) -> DoneLine | None:
    """The whole Libro.fm library (there is no incremental read): `done.state.incremental` is false."""
    current = parse_tokens(LibroTokens, tokens)
    start = resume_page(cursor, "librofm.library")
    return await stream_pages(
        ctx,
        "librofm.library",
        start,
        lambda page: librofm.library_page(ctx.http, current, page),
        lambda _: DoneState(incremental=False).wire(),
    )


@op("librofm.wishlist", version=1, args=WishlistArgs, provider="librofm", hosts=libro_hosts)
async def librofm_wishlist(
    args: WishlistArgs, tokens: dict[str, Any] | None, ctx: OpContext, cursor: str | None
) -> DoneLine | None:
    current = parse_tokens(LibroTokens, tokens)
    start = resume_page(cursor, "librofm.wishlist")
    return await stream_pages(
        ctx, "librofm.wishlist", start, lambda page: librofm.wishlist_page(ctx.http, current, page)
    )


@op("librofm.findIsbns", version=1, args=BooksArgs, provider="librofm", hosts=libro_hosts)
async def librofm_find_isbns(
    args: BooksArgs, tokens: dict[str, Any] | None, ctx: OpContext, cursor: str | None
) -> DoneLine | None:
    """Each book's Libro.fm audiobook ISBN. A 429 backs off on a shared pacer (unpaced until then); the cursor carries
    the pace (`state.paceMs`) and `done` carries `retryAfterMs` while it is raised."""
    current = parse_tokens(LibroTokens, tokens)
    keys = [book.key for book in args.books]
    start = decode_batch_cursor(cursor, "librofm.findIsbns", args_fingerprint(keys))
    pacer = batch_pacer(ctx, start, min_s=0.0)
    give_up = GiveUp(ctx.emit)

    async def work(book: BookQuery) -> MatchOutcome:
        return await librofm.find_isbn(ctx.http, current, book, pacer, give_up)

    return await run_paced_batch(
        ctx, "librofm.findIsbns", args.books, keys, work, concurrency=LIBRO_CONCURRENCY, start=start, pacer=pacer
    )


@op("librofm.price", version=1, args=LibroPriceArgs, provider="librofm", hosts=libro_hosts)
async def librofm_price(
    args: LibroPriceArgs, tokens: dict[str, Any] | None, ctx: OpContext, cursor: str | None
) -> DoneLine | None:
    """Each ISBN's Libro.fm price (us, ca, uk and au only). A retry cut short by the budget leaves the ISBN for the
    continuation call, except the call's first ISBN, which reports it, so every call makes progress. Once throttling
    outlasts the backoff the batch gives up (one warning) and `done` carries `retryAfterMs`."""
    if ctx.locale not in LIBRO_PRICE_LOCALES:
        raise OpError("bad_request", "unsupported locale")
    current = parse_tokens(LibroTokens, tokens)
    start = decode_batch_cursor(cursor, "librofm.price", args_fingerprint(args.isbns))
    give_up = GiveUp(ctx.emit)
    first = args.isbns[start.index] if start.index < len(args.isbns) else None

    async def work(isbn: str) -> PriceOutcome:
        if give_up.reason is not None:  # Libro.fm is throttling: the rest of the batch skips without a request
            return PriceOutcome(key=isbn, retailer="librofm", format="audiobook", status="skip", reason=give_up.reason)
        # A unit already running when the budget runs low stops retrying, so the op still ends with `done`.
        outcome = await librofm.price_isbn(
            ctx.http, current, ctx.locale, isbn, lambda: not ctx.should_yield(), sleep=ctx.sleep, final=isbn == first
        )
        if outcome.reason == "throttled":
            await give_up.trip("throttled", "throttled", librofm.LIBRO_THROTTLED)
        return outcome

    done = await run_batch(
        ctx, "librofm.price", args.isbns, args.isbns, work, concurrency=LIBRO_CONCURRENCY, start=start
    )
    # Its own waits (2, 4, 8 s) ran out: ask the client to hold off at least the longest of them.
    retry_after = round(librofm.THROTTLE_DELAYS_S[-1] * 1000) if give_up.reason == "throttled" else None
    return done.model_copy(update={"retry_after_ms": retry_after})
