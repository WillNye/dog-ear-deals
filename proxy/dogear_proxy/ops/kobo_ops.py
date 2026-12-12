"""Kobo ops."""

from typing import Any

from dogear_proxy.contracts import (
    CURSOR_MAX_CHARS,
    BookQuery,
    DoneState,
    KoboLibraryArgs,
    KoboSearchArgs,
    PriceOutcome,
    RemovedBook,
    WishlistArgs,
)
from dogear_proxy.ops.batch import args_fingerprint, batch_pacer, decode_batch_cursor, run_paced_batch
from dogear_proxy.ops.common import parse_tokens, resume_page, resume_token_state, stream_pages
from dogear_proxy.ops.registry import op
from dogear_proxy.retailers import GiveUp, LibraryPage, kobo
from dogear_proxy.schemas import KoboTokens, Locale
from dogear_proxy.stream import DoneLine, OpContext, TokensLine

FULL_SYNC_KEY = "fullSync"
"""Cursor state of a `kobo.library` call that fell back to a full sync."""


def kobo_hosts(locale: Locale) -> frozenset[str]:
    return frozenset({kobo.STORE_HOST})


def kobo_session(ctx: OpContext, tokens: dict[str, Any] | None) -> kobo.KoboSession:
    """The op's Kobo session. A refresh emits a `tokens` line: Kobo rotates the refresh token, so the browser must
    store it or its next refresh fails. The proxy never keeps it."""
    current = parse_tokens(KoboTokens, tokens)

    async def emit_tokens(fresh: KoboTokens) -> None:
        await ctx.emit(TokensLine(provider="kobo", tokens=fresh.model_dump(by_alias=True)))

    return kobo.KoboSession(ctx.http, current, emit_tokens, ctx.should_yield)


@op("kobo.library", version=1, args=KoboLibraryArgs, provider="kobo", hosts=kobo_hosts)
async def kobo_library(
    args: KoboLibraryArgs, tokens: dict[str, Any] | None, ctx: OpContext, cursor: str | None
) -> DoneLine | None:
    """E-books and audiobooks from one sync: the whole library, or with `syncToken` only what changed since the sync
    that returned it. A cursor's token wins over the arg.

    Ends with `done.state` `{syncToken, incremental}`: the last sync token Kobo sent (for the next incremental sync;
    null when there is none, or when it is longer than `syncToken` may be, so the next sync is a full one) and
    whether this sync honored `args.syncToken`. When Kobo refuses the token on the first page (a 4xx other than an
    auth rejection or a 429: likely a stale token), the call starts over once with a full sync and reports
    `incremental: false`; its checkpoints carry that, so continuations report it too. Books Kobo reports as removed
    (returned) are never items: every `done` of a call that saw some, including a `more` one, lists them as
    `removed: [{key, title, authors}]`, where `key` is the retailer (`kobo_ebook`/`kobo_audiobook`). The client
    collects them from every `done` of the continuation chain (see `DoneState.removed`)."""
    session = kobo_session(ctx, tokens)
    if cursor is not None:
        token, before, state = resume_token_state(cursor, "kobo.library")
    else:
        token, before, state = args.sync_token or "", 0, {}
    fell_back = bool(state.get(FULL_SYNC_KEY))
    first_page = cursor is None

    async def fetch(at: str) -> LibraryPage[str]:
        nonlocal first_page, fell_back
        if not first_page or not args.sync_token:
            return await session.library_page(at)
        first_page = False
        try:
            return await session.library_page(at)
        except kobo.KoboSyncRejected:  # likely a stale sync token: start over with a full sync, once
            fell_back = True
            return await session.library_page("")

    def final_state(token: str) -> dict[str, Any]:
        usable = token if token and len(token) <= CURSOR_MAX_CHARS else None
        incremental = bool(args.sync_token) and not fell_back
        return DoneState(incremental=incremental).wire() | {"syncToken": usable}  # null: the next sync is full

    def cursor_state() -> dict[str, int]:
        return {FULL_SYNC_KEY: 1} if fell_back else {}

    done = await stream_pages(ctx, "kobo.library", (token, before), fetch, final_state, cursor_state)
    if session.removed:
        removed = [RemovedBook.model_validate(book) for book in session.removed]
        done = done.model_copy(update={"state": {**(done.state or {}), **DoneState(removed=removed).wire()}})
    return done


@op("kobo.wishlist", version=1, args=WishlistArgs, provider="kobo", hosts=kobo_hosts)
async def kobo_wishlist(
    args: WishlistArgs, tokens: dict[str, Any] | None, ctx: OpContext, cursor: str | None
) -> DoneLine | None:
    """E-books and audiobooks on the Kobo wishlist, 100 entries per page, without prices."""
    session = kobo_session(ctx, tokens)
    start = resume_page(cursor, "kobo.wishlist", first=0)

    async def fetch(page_index: int) -> LibraryPage[int]:
        return await kobo.wishlist_page(session, page_index)

    return await stream_pages(ctx, "kobo.wishlist", start, fetch)


@op("kobo.search", version=1, args=KoboSearchArgs, provider="kobo", hosts=kobo_hosts)
async def kobo_search(
    args: KoboSearchArgs, tokens: dict[str, Any] | None, ctx: OpContext, cursor: str | None
) -> DoneLine | None:
    """One `PriceOutcome` per book from Kobo's product search, in one format. Concurrent searches share the session,
    so a rejected access token is refreshed once for the whole batch. A 429 backs off on a shared pacer (unpaced until
    then); the cursor carries the pace (`state.paceMs`) and `done` carries `retryAfterMs` while it is raised."""
    session = kobo_session(ctx, tokens)
    # The format is part of the fingerprint: an e-book cursor must not resume an audiobook search.
    keys = [f"{args.format}:{book.key}" for book in args.books]
    start = decode_batch_cursor(cursor, "kobo.search", args_fingerprint(keys))
    pacer = batch_pacer(ctx, start, min_s=0.0)
    give_up = GiveUp(ctx.emit)

    async def work(book: BookQuery) -> PriceOutcome:
        return await kobo.search_book(session, ctx.locale, args.format, book, pacer, give_up)

    return await run_paced_batch(
        ctx, "kobo.search", args.books, keys, work, concurrency=kobo.SEARCH_CONCURRENCY, start=start, pacer=pacer
    )
