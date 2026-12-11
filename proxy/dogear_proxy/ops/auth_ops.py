"""Amazon device registration and deregistration ops."""

import time
from typing import Annotated, Any

from pydantic import Field, SecretStr, StringConstraints, ValidationError, field_validator

from dogear_proxy.ops.registry import op
from dogear_proxy.retailers import chirp, kobo, librofm
from dogear_proxy.retailers.amazon.auth import deregister, ensure_fresh, register
from dogear_proxy.retailers.amazon.locales import AMAZON_LOCALES
from dogear_proxy.schemas import AmazonTokens, Locale, OpArgs
from dogear_proxy.stream import DoneLine, ItemLine, OpContext, OpError, TokensLine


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


class ChirpSignInArgs(OpArgs):
    email: str = Field(min_length=1)
    password: SecretStr = Field(min_length=1)


class LibroSignInArgs(OpArgs):
    username: str = Field(min_length=1)
    password: SecretStr = Field(min_length=1)


DeviceId = Annotated[str, StringConstraints(pattern=r"^[0-9a-f]{64}$")]
SerialNumber = Annotated[str, StringConstraints(pattern=r"^[0-9a-f]{32}$")]


class KoboActivateStartArgs(OpArgs):
    device_id: DeviceId | None = None
    serial_number: SerialNumber | None = None


class KoboActivatePollArgs(OpArgs):
    poll_url: str
    device_id: DeviceId
    serial_number: SerialNumber

    @field_validator("poll_url")
    @classmethod
    def _poll_url_on_kobo(cls, value: str) -> str:
        if not kobo.is_allowed_poll_url(value):
            raise ValueError("poll_url is not a Kobo URL")
        return value


def _chirp_hosts(locale: Locale) -> frozenset[str]:
    return frozenset({chirp.CHIRP_HOST})


def _libro_hosts(locale: Locale) -> frozenset[str]:
    return frozenset({librofm.LIBRO_HOST})


def _kobo_hosts(locale: Locale) -> frozenset[str]:
    return kobo.KOBO_HOSTS


@op("chirp.signIn", version=1, args=ChirpSignInArgs, provider="chirp", hosts=_chirp_hosts)
async def chirp_sign_in(
    args: ChirpSignInArgs, tokens: dict[str, Any] | None, ctx: OpContext, cursor: str | None
) -> DoneLine | None:
    result = await chirp.sign_in(ctx.http, args.email, args.password)
    await ctx.emit(TokensLine(provider="chirp", tokens=result.model_dump(by_alias=True)))
    return None


@op("librofm.signIn", version=1, args=LibroSignInArgs, provider="librofm", hosts=_libro_hosts)
async def librofm_sign_in(
    args: LibroSignInArgs, tokens: dict[str, Any] | None, ctx: OpContext, cursor: str | None
) -> DoneLine | None:
    result = await librofm.sign_in(ctx.http, args.username, args.password)
    await ctx.emit(TokensLine(provider="librofm", tokens=result.model_dump(by_alias=True)))
    return None


@op("kobo.activateStart", version=1, args=KoboActivateStartArgs, provider="kobo", hosts=_kobo_hosts)
async def kobo_activate_start(
    args: KoboActivateStartArgs, tokens: dict[str, Any] | None, ctx: OpContext, cursor: str | None
) -> DoneLine | None:
    activation = await kobo.activate_start(ctx.http, args.device_id, args.serial_number)
    await ctx.emit(
        ItemLine(
            data={
                "activationUrl": activation.activation_url,
                "code": activation.code,
                "pollUrl": activation.poll_url,
                "deviceId": activation.device_id,
                "serialNumber": activation.serial_number,
            }
        )
    )
    return None


@op("kobo.activatePoll", version=1, args=KoboActivatePollArgs, provider="kobo", hosts=_kobo_hosts)
async def kobo_activate_poll(
    args: KoboActivatePollArgs, tokens: dict[str, Any] | None, ctx: OpContext, cursor: str | None
) -> DoneLine | None:
    user = await kobo.poll_activation(ctx.http, args.poll_url)
    if user is None:
        await ctx.emit(ItemLine(data={"status": "pending"}))
        return None
    result = await kobo.authenticate_device(ctx.http, args.device_id, args.serial_number, user)
    await ctx.emit(TokensLine(provider="kobo", tokens=result.model_dump(by_alias=True)))
    await ctx.emit(ItemLine(data={"status": "complete"}))
    return None
