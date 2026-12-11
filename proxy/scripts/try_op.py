"""Run one library op against the live retailer with the desktop app's saved sign-in, calling the handler directly.

Usage: uv run python scripts/try_op.py {audible,kindle,chirp,librofm,kobo}.library

Reads `~/Library/Application Support/TBR Deal Finder/{audible,chirp,librofm,kobo}.json` and never writes them. Prints
only counts, the sequence of line types, the elapsed time and the lengths of Kobo sync tokens: never a token, cookie,
title or other response value. An Amazon refresh stays in memory. A Kobo refresh is refused (it would rotate the desktop app's refresh token): the
run stops instead.
"""

import asyncio
import json
import sys
import time
from collections import Counter
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import httpx

import dogear_proxy.ops  # noqa: F401 -- registers the ops
from dogear_proxy.http_client import HttpClient
from dogear_proxy.ops.registry import OpSpec, lookup
from dogear_proxy.retailers import kobo
from dogear_proxy.schemas import KoboTokens, Locale
from dogear_proxy.stream import CheckpointLine, ItemLine, OpContext, OpError, StreamLine

APP_DIR = Path.home() / "Library" / "Application Support" / "TBR Deal Finder"
OPS = ("audible.library", "kindle.library", "chirp.library", "librofm.library", "kobo.library")
BUDGET_S = 300.0


class Stop(Exception):
    """Stop the run. The message is printed, so it must never contain a token or response value."""


def _load(name: str) -> dict[str, Any]:
    try:
        data = json.loads((APP_DIR / f"{name}.json").read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise Stop(f"no usable saved sign-in for {name} ({type(exc).__name__})") from None
    if not isinstance(data, dict):
        raise Stop(f"unexpected saved sign-in format for {name}")
    return data


def _tokens(op_name: str) -> tuple[Locale, dict[str, Any]]:
    """The op's tokens in the browser's (camelCase) shape, built from the desktop app's files."""
    try:
        if op_name in ("audible.library", "kindle.library"):
            raw = _load("audible")
            expires = raw.get("expires")
            return raw["locale_code"], {
                "locale": raw["locale_code"],
                "adpToken": raw["adp_token"],
                "devicePrivateKey": raw["device_private_key"],
                "accessToken": raw["access_token"],
                "accessTokenExpiresMs": int(expires * 1000) if isinstance(expires, int | float) else 0,
                "refreshToken": raw["refresh_token"],
                "websiteCookies": raw["website_cookies"],
                "storeAuthenticationCookie": raw.get("store_authentication_cookie"),
                "deviceSerial": str((raw.get("device_info") or {}).get("device_serial_number", "")),
            }
        if op_name == "chirp.library":
            return "us", {"token": _load("chirp")["data"]["signIn"]["user"]["token"]}
        if op_name == "librofm.library":
            return "us", {"accessToken": _load("librofm")["access_token"]}
        raw = _load("kobo")
        return "us", {
            "deviceId": raw["DeviceId"],
            "serialNumber": raw["SerialNumber"],
            "accessToken": raw["AccessToken"],
            "refreshToken": raw.get("RefreshToken"),
            "userKey": raw["UserKey"],
            "userId": raw["UserId"],
            "userEmail": raw.get("UserEmail"),
        }
    except (KeyError, TypeError) as exc:
        raise Stop(f"could not read the saved sign-in ({type(exc).__name__})") from None


async def _refuse_kobo_refresh(http: HttpClient, tokens: KoboTokens) -> KoboTokens:
    raise Stop(
        "Kobo rejected the saved access token (401). Not refreshing: that would rotate the desktop app's refresh "
        "token. Open the desktop app so it refreshes its Kobo sign-in, then rerun."
    )


def _compress(types: list[str]) -> str:
    out: list[str] = []
    for name in types:
        if out and out[-1].split("×")[0] == name:
            count = int(out[-1].split("×")[1]) if "×" in out[-1] else 1
            out[-1] = f"{name}×{count + 1}"
        else:
            out.append(name)
    return " ".join(out)


SYNC_TOKEN_LENGTHS: list[int] = []
"""Length of every Kobo `x-kobo-synctoken` response header seen. Only lengths are kept, never values."""


class MeasuringHttpClient(HttpClient):
    async def request(self, method: str, url: str, **kwargs: Any) -> httpx.Response:
        response = await super().request(method, url, **kwargs)
        token = response.headers.get("x-kobo-synctoken")
        if token is not None:
            SYNC_TOKEN_LENGTHS.append(len(token))
        return response


@dataclass
class Invocation:
    types: list[str] = field(default_factory=list)
    checkpoint: str | None = None
    state: dict[str, Any] | None = None
    error: OpError | None = None


async def _invoke(
    spec: OpSpec, locale: Locale, tokens: dict[str, Any], cursor: str | None, items: Counter[str]
) -> Invocation:
    result = Invocation()

    async def emit(line: StreamLine) -> None:
        result.types.append(line.type)
        if isinstance(line, ItemLine):
            items[str(line.data.get("retailer"))] += 1
        elif isinstance(line, CheckpointLine):
            result.checkpoint = line.cursor

    http = MeasuringHttpClient(spec.hosts(locale))
    ctx = OpContext(locale=locale, http=http, emit=emit, deadline=time.monotonic() + BUDGET_S)
    try:
        done = await spec.handler(spec.args.model_validate({}), tokens, ctx, cursor)
        result.state = done.state if done is not None else None
    except OpError as exc:
        result.error = exc
    finally:
        await http.aclose()
    return result


async def run(op_name: str) -> int:
    kobo.refresh_access_token = _refuse_kobo_refresh  # never call the real refresh endpoint
    spec = lookup(op_name, 1)
    locale, tokens = _tokens(op_name)
    started = time.monotonic()
    cursor: str | None = None
    items: Counter[str] = Counter()
    invocation = 0
    while True:
        invocation += 1
        result = await _invoke(spec, locale, tokens, cursor, items)
        if result.error is not None:
            exc = result.error
            print(f"{op_name} run {invocation}: {_compress(result.types)} error")
            print(f"{op_name}: error {exc.code} (retryable {exc.retryable}, HTTP {exc.upstream_status}): {exc.message}")
            return 1
        print(f"{op_name} run {invocation}: {_compress(result.types)} done")
        if not (result.state and result.state.get("more")):
            break
        cursor = result.checkpoint
    elapsed = time.monotonic() - started
    total = sum(items.values())
    per_retailer = ", ".join(f"{name} {count}" for name, count in sorted(items.items()))
    print(f"{op_name}: {total} items ({per_retailer}) in {elapsed:.1f}s over {invocation} invocation(s)")
    if result.state is not None and "syncToken" in result.state:
        print(f"{op_name}: done state has a sync token: {result.state['syncToken'] is not None}")
    if SYNC_TOKEN_LENGTHS:
        print(f"{op_name}: x-kobo-synctoken lengths {SYNC_TOKEN_LENGTHS} (max {max(SYNC_TOKEN_LENGTHS)})")
    return 0


def main() -> int:
    if len(sys.argv) != 2 or sys.argv[1] not in OPS:
        print(f"usage: try_op.py {{{','.join(OPS)}}}", file=sys.stderr)
        return 2
    op_name = sys.argv[1]
    try:
        return asyncio.run(run(op_name))
    except Stop as exc:
        print(f"{op_name}: stopped: {exc}")
        return 1
    except Exception as exc:  # noqa: BLE001 -- never print a traceback: messages could carry response values
        print(f"{op_name}: failed: {type(exc).__name__}")
        return 1


if __name__ == "__main__":
    sys.exit(main())
