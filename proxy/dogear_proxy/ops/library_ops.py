"""One streamed library op per retailer.

Each op emits an `item` per owned book and a `progress` line per page. After a page whose successor exists it emits
a `checkpoint`; the cursor is opaque base64url JSON naming the op, where the next page starts and how many items came
before it, and never holds a credential. Resuming from a checkpoint neither repeats nor skips items. When the op's
budget runs low it returns `done` with `state.more` right after a checkpoint, and the client resumes from it.
"""

import base64
import binascii
import json
import re
from collections.abc import Awaitable, Callable
from typing import Any

from pydantic import BaseModel, ValidationError

from dogear_proxy.ops.registry import op
from dogear_proxy.retailers import LibraryPage, chirp, kobo, librofm
from dogear_proxy.retailers.amazon.library import (
    AmazonSession,
    KindlePacer,
    audible_host,
    audible_library_page,
    kindle_host,
    kindle_library_page,
)
from dogear_proxy.retailers.amazon.locales import AMAZON_LOCALES
from dogear_proxy.schemas import AmazonTokens, ChirpTokens, KoboTokens, LibroTokens, Locale, OpArgs
from dogear_proxy.stream import CheckpointLine, DoneLine, ItemLine, OpContext, OpError, ProgressLine, TokensLine


class LibraryArgs(OpArgs):
    """Library ops take no args (Plan 1 has no incremental `since`)."""


CURSOR_MAX_CHARS = 16_384
"""Longest cursor accepted, and so the longest one emitted. Kobo sync tokens are opaque upstream values of unknown
length; this leaves them room while staying far under the 65,536-byte request body limit."""
_CURSOR_CHARS = re.compile(r"[A-Za-z0-9_-]+")


def _invalid_cursor() -> OpError:
    return OpError("bad_request", "invalid cursor")


def encode_cursor(op_name: str, position: int | str, done: int) -> str:
    key = "page" if isinstance(position, int) else "token"
    raw = json.dumps({"op": op_name, key: position, "done": done}, separators=(",", ":")).encode()
    cursor = base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")
    if len(cursor) > CURSOR_MAX_CHARS:  # never hand out a cursor that resuming would reject
        raise OpError("upstream_error", "internal error")
    return cursor


def _decode_cursor(cursor: str, op_name: str, key: str) -> tuple[object, int]:
    if len(cursor) > CURSOR_MAX_CHARS or not _CURSOR_CHARS.fullmatch(cursor):
        raise _invalid_cursor()
    try:
        data = json.loads(base64.urlsafe_b64decode(cursor + "=" * (-len(cursor) % 4)))
    except (ValueError, binascii.Error):  # UnicodeDecodeError and JSONDecodeError are ValueErrors
        raise _invalid_cursor() from None
    if not isinstance(data, dict) or set(data) != {"op", key, "done"} or data["op"] != op_name:
        raise _invalid_cursor()
    done = data["done"]
    if isinstance(done, bool) or not isinstance(done, int) or done < 0:
        raise _invalid_cursor()
    return data[key], done


def _resume_page(cursor: str | None, op_name: str) -> tuple[int, int]:
    """(page, items before it); a fresh run starts at page 1."""
    if cursor is None:
        return 1, 0
    page, done = _decode_cursor(cursor, op_name, "page")
    if isinstance(page, bool) or not isinstance(page, int) or page < 1:
        raise _invalid_cursor()
    return page, done


def _resume_token(cursor: str | None, op_name: str) -> tuple[str, int]:
    """(upstream token, items before it); a fresh run starts with the empty token."""
    if cursor is None:
        return "", 0
    token, done = _decode_cursor(cursor, op_name, "token")
    if not isinstance(token, str) or not token:
        raise _invalid_cursor()
    return token, done


def _tokens[T: BaseModel](model: type[T], tokens: dict[str, Any] | None) -> T:
    if tokens is None:
        raise OpError("bad_request", "tokens required")
    try:
        return model.model_validate(tokens)
    except ValidationError:  # never echo: the error would carry the token values
        raise OpError("bad_request", "invalid tokens") from None


async def _stream[P: (int, str)](
    ctx: OpContext,
    op_name: str,
    start: tuple[P, int],
    fetch: Callable[[P], Awaitable[LibraryPage[P]]],
    final_state: Callable[[P], dict[str, Any]] | None = None,
) -> DoneLine:
    position, done = start
    while True:
        page = await fetch(position)
        for item in page.items:
            await ctx.emit(ItemLine(data=item.model_dump(by_alias=True)))
        done += len(page.items)
        await ctx.emit(ProgressLine(done=done, total=page.total))
        position = page.next
        if not page.more:
            return DoneLine(state=final_state(position) if final_state else None)
        # Only now is every item of the page out, so resuming here neither repeats nor skips one.
        await ctx.emit(CheckpointLine(cursor=encode_cursor(op_name, position, done)))
        if ctx.should_yield():
            return DoneLine(state={"more": True})


# --- Amazon -------------------------------------------------------------------------------------------------------


def _amazon_domain(locale: Locale) -> str | None:
    entry = AMAZON_LOCALES.get(locale)
    return None if entry is None else entry.domain


def _audible_hosts(locale: Locale) -> frozenset[str]:
    domain = _amazon_domain(locale)
    return frozenset() if domain is None else frozenset({audible_host(domain), f"api.amazon.{domain}"})


def _kindle_hosts(locale: Locale) -> frozenset[str]:
    domain = _amazon_domain(locale)
    return frozenset() if domain is None else frozenset({kindle_host(domain), f"api.amazon.{domain}"})


async def _amazon_session(ctx: OpContext, tokens: dict[str, Any] | None) -> AmazonSession:
    current = _tokens(AmazonTokens, tokens)
    if current.locale != ctx.locale:
        raise OpError("bad_request", "invalid tokens")

    async def emit_tokens(fresh: AmazonTokens) -> None:
        await ctx.emit(TokensLine(provider="amazon", tokens=fresh.model_dump(by_alias=True)))

    return AmazonSession(ctx.http, current, emit_tokens)


def _require_amazon_locale(locale: Locale) -> None:
    if _amazon_domain(locale) is None:
        raise OpError("bad_request", "unsupported locale")


@op("audible.library", version=1, args=LibraryArgs, provider="amazon", hosts=_audible_hosts)
async def audible_library(
    args: LibraryArgs, tokens: dict[str, Any] | None, ctx: OpContext, cursor: str | None
) -> DoneLine | None:
    _require_amazon_locale(ctx.locale)
    session = await _amazon_session(ctx, tokens)
    start = _resume_page(cursor, "audible.library")
    await session.start()
    return await _stream(ctx, "audible.library", start, lambda page: audible_library_page(session, page))


@op("kindle.library", version=1, args=LibraryArgs, provider="amazon", hosts=_kindle_hosts)
async def kindle_library(
    args: LibraryArgs, tokens: dict[str, Any] | None, ctx: OpContext, cursor: str | None
) -> DoneLine | None:
    _require_amazon_locale(ctx.locale)
    session = await _amazon_session(ctx, tokens)
    start = _resume_token(cursor, "kindle.library")
    await session.start()  # the access token rides in Kindle's Cookie header
    pacer = KindlePacer(ctx.clock, ctx.sleep, ctx.deadline)
    return await _stream(ctx, "kindle.library", start, lambda token: kindle_library_page(session, pacer, token))


# --- Chirp, Libro.fm, Kobo ----------------------------------------------------------------------------------------


def _chirp_hosts(locale: Locale) -> frozenset[str]:
    return frozenset({chirp.CHIRP_HOST})


def _libro_hosts(locale: Locale) -> frozenset[str]:
    return frozenset({librofm.LIBRO_HOST})


def _kobo_hosts(locale: Locale) -> frozenset[str]:
    return frozenset({kobo.STORE_HOST})


@op("chirp.library", version=1, args=LibraryArgs, provider="chirp", hosts=_chirp_hosts)
async def chirp_library(
    args: LibraryArgs, tokens: dict[str, Any] | None, ctx: OpContext, cursor: str | None
) -> DoneLine | None:
    current = _tokens(ChirpTokens, tokens)
    start = _resume_page(cursor, "chirp.library")
    return await _stream(ctx, "chirp.library", start, lambda page: chirp.library_page(ctx.http, current, page))


@op("librofm.library", version=1, args=LibraryArgs, provider="librofm", hosts=_libro_hosts)
async def librofm_library(
    args: LibraryArgs, tokens: dict[str, Any] | None, ctx: OpContext, cursor: str | None
) -> DoneLine | None:
    current = _tokens(LibroTokens, tokens)
    start = _resume_page(cursor, "librofm.library")
    return await _stream(ctx, "librofm.library", start, lambda page: librofm.library_page(ctx.http, current, page))


@op("kobo.library", version=1, args=LibraryArgs, provider="kobo", hosts=_kobo_hosts)
async def kobo_library(
    args: LibraryArgs, tokens: dict[str, Any] | None, ctx: OpContext, cursor: str | None
) -> DoneLine | None:
    """E-books and audiobooks from one sync. Ends with `done.state.syncToken`, the last sync token Kobo sent."""
    current = _tokens(KoboTokens, tokens)
    start = _resume_token(cursor, "kobo.library")

    async def emit_tokens(fresh: KoboTokens) -> None:
        # Kobo rotates the refresh token: the browser must store this or the next refresh fails.
        await ctx.emit(TokensLine(provider="kobo", tokens=fresh.model_dump(by_alias=True)))

    session = kobo.KoboSession(ctx.http, current, emit_tokens)
    return await _stream(ctx, "kobo.library", start, session.library_page, lambda token: {"syncToken": token or None})
