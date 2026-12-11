"""Amazon device registration and deregistration ops."""

import time
from typing import Annotated, Any

from pydantic import Field, StringConstraints, ValidationError

from dogear_proxy.ops.registry import op
from dogear_proxy.retailers.amazon.auth import deregister, ensure_fresh, register
from dogear_proxy.retailers.amazon.locales import AMAZON_LOCALES
from dogear_proxy.schemas import AmazonTokens, Locale, OpArgs
from dogear_proxy.stream import DoneLine, OpContext, OpError, TokensLine


class RegisterArgs(OpArgs):
    code: str = Field(min_length=1)
    code_verifier: str = Field(min_length=1)
    serial: Annotated[str, StringConstraints(pattern=r"^[0-9A-F]{32}$")]


class DeregisterArgs(OpArgs):
    pass


def _hosts(locale: Locale) -> frozenset[str]:
    entry = AMAZON_LOCALES.get(locale)
    return frozenset() if entry is None else frozenset({f"api.amazon.{entry.domain}"})


def _domain(locale: Locale) -> str:
    entry = AMAZON_LOCALES.get(locale)
    if entry is None:
        raise OpError("bad_request", "unsupported locale")
    return entry.domain


@op("amazon.register", version=1, args=RegisterArgs, provider="amazon", hosts=_hosts)
async def amazon_register(
    args: RegisterArgs, tokens: dict[str, Any] | None, ctx: OpContext, cursor: str | None
) -> DoneLine | None:
    domain = _domain(ctx.locale)
    registered = await register(
        ctx.http, code=args.code, code_verifier=args.code_verifier, domain=domain, serial=args.serial
    )
    await ctx.emit(TokensLine(provider="amazon", tokens=registered.model_dump(by_alias=True)))
    return None


@op("amazon.deregister", version=1, args=DeregisterArgs, provider="amazon", hosts=_hosts)
async def amazon_deregister(
    args: DeregisterArgs, tokens: dict[str, Any] | None, ctx: OpContext, cursor: str | None
) -> DoneLine | None:
    _domain(ctx.locale)
    if tokens is None:
        raise OpError("bad_request", "tokens required")
    try:
        current = AmazonTokens.model_validate(tokens)
    except ValidationError:
        raise OpError("bad_request", "invalid tokens") from None
    if current.locale != ctx.locale:
        raise OpError("bad_request", "invalid tokens")
    try:
        refreshed = await ensure_fresh(ctx.http, current, int(time.time() * 1000))
        await deregister(ctx.http, refreshed or current)
    except OpError as exc:
        if exc.code != "auth_expired":  # a rejected token means the device is already gone: cleanup succeeded
            raise
    return None
