"""Helpers shared by the Audible and Kindle ops: the locale's Amazon domain, host allowlists and the op's session."""

from typing import Any

from dogear_proxy.ops.common import parse_tokens
from dogear_proxy.retailers.amazon.locales import AMAZON_LOCALES
from dogear_proxy.retailers.amazon.session import AmazonSession, audible_host, kindle_host
from dogear_proxy.schemas import AmazonTokens, Locale
from dogear_proxy.stream import OpContext, OpError, TokensLine


def amazon_domain(locale: Locale) -> str | None:
    entry = AMAZON_LOCALES.get(locale)
    return None if entry is None else entry.domain


def require_amazon_locale(locale: Locale) -> None:
    if amazon_domain(locale) is None:
        raise OpError("bad_request", "unsupported locale")


def audible_hosts(locale: Locale) -> frozenset[str]:
    domain = amazon_domain(locale)
    return frozenset() if domain is None else frozenset({audible_host(domain), f"api.amazon.{domain}"})


def kindle_library_hosts(locale: Locale) -> frozenset[str]:
    domain = amazon_domain(locale)
    return frozenset() if domain is None else frozenset({kindle_host(domain), f"api.amazon.{domain}"})


async def amazon_session(ctx: OpContext, tokens: dict[str, Any] | None) -> AmazonSession:
    """The op's session. Tokens for another locale than the request's are invalid. A refresh emits the new tokens
    as a `tokens` line before any further request."""
    current = parse_tokens(AmazonTokens, tokens)
    if current.locale != ctx.locale:
        raise OpError("bad_request", "invalid tokens")

    async def emit_tokens(fresh: AmazonTokens) -> None:
        await ctx.emit(TokensLine(provider="amazon", tokens=fresh.model_dump(by_alias=True)))

    return AmazonSession(ctx.http, current, emit_tokens)
