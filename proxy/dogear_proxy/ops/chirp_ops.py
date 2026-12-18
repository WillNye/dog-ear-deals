"""Chirp ops."""

from typing import Any

from dogear_proxy.contracts import BooksArgs, DoneState, WishlistArgs
from dogear_proxy.ops.batch import args_fingerprint, batch_pacer, decode_batch_cursor, run_paced_batch
from dogear_proxy.ops.common import LibraryArgs, parse_tokens, resume_page, stream_pages
from dogear_proxy.ops.registry import op
from dogear_proxy.retailers import GiveUp, chirp
from dogear_proxy.schemas import ChirpTokens, Locale
from dogear_proxy.stream import DoneLine, OpContext

SEARCH_CONCURRENCY = 10


def chirp_hosts(locale: Locale) -> frozenset[str]:
    return frozenset({chirp.CHIRP_HOST})


@op("chirp.library", version=1, args=LibraryArgs, provider="chirp", hosts=chirp_hosts)
async def chirp_library(
    args: LibraryArgs, tokens: dict[str, Any] | None, ctx: OpContext, cursor: str | None
) -> DoneLine | None:
    """The whole Chirp library (there is no incremental read): `done.state.incremental` is false."""
    current = parse_tokens(ChirpTokens, tokens)
    start = resume_page(cursor, "chirp.library")
    return await stream_pages(
        ctx, "chirp.library", start, lambda page: chirp.library_page(ctx.http, current, page), _full_read
    )


@op("chirp.search", version=1, args=BooksArgs, provider="chirp", hosts=chirp_hosts)
async def chirp_search(
    args: BooksArgs, tokens: dict[str, Any] | None, ctx: OpContext, cursor: str | None
) -> DoneLine | None:
    """Price each book on Chirp. Tokens are optional: without them the search is anonymous (prices don't need a
    sign-in); with them the bearer is sent until Chirp rejects it (one `auth_expired` warning, then anonymous). The
    cursor's `state.authDropped` carries the drop to continuation calls. A 429 backs off on a shared pacer (unpaced
    until then); the cursor carries the pace (`state.paceMs`) and `done` carries `retryAfterMs` while it is raised."""
    current = None if tokens is None else parse_tokens(ChirpTokens, tokens)
    keys = [book.key for book in args.books]
    start = decode_batch_cursor(cursor, "chirp.search", args_fingerprint(keys))
    auth = chirp.ChirpAuthState(ctx.emit, dropped=bool(start.state.get("authDropped")))
    pacing = chirp.SearchPacing(batch_pacer(ctx, start, min_s=0.0), GiveUp(ctx.emit))
    return await run_paced_batch(
        ctx,
        "chirp.search",
        args.books,
        keys,
        lambda book: chirp.search_book(ctx.http, current, book, auth, pacing),
        concurrency=SEARCH_CONCURRENCY,
        start=start,
        pacer=pacing.pacer,
        state=lambda: {"authDropped": int(auth.dropped)},
    )


def _full_read(_: int) -> dict[str, Any]:
    return DoneState(incremental=False).wire()


def _wishlist_state(_: int) -> dict[str, Any]:
    return DoneState(only_on_sale=chirp.WISHLIST_ONLY_ON_SALE).wire()


@op("chirp.wishlist", version=1, args=WishlistArgs, provider="chirp", hosts=chirp_hosts)
async def chirp_wishlist(
    args: WishlistArgs, tokens: dict[str, Any] | None, ctx: OpContext, cursor: str | None
) -> DoneLine | None:
    """The Chirp wishlist. `done.state.onlyOnSale` says whether it lists only books on sale (see
    `chirp.WISHLIST_ONLY_ON_SALE`)."""
    current = parse_tokens(ChirpTokens, tokens)
    start = resume_page(cursor, "chirp.wishlist")
    return await stream_pages(
        ctx,
        "chirp.wishlist",
        start,
        lambda page: chirp.wishlist_page(ctx.http, current, page),
        final_state=_wishlist_state,
    )
