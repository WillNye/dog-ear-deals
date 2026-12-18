"""Run one registered op against the live retailer with the desktop app's saved sign-in, through the real op driver.

Usage: uv run python scripts/try_op.py <op> [--args '<json>'] [--locale xx] [--anonymous] [--show-ids]
           [--then-incremental]

Reads `~/Library/Application Support/TBR Deal Finder/{audible,chirp,librofm,kobo}.json` (chosen by the op's provider)
and never writes them. Continues while `done.state.more` is set, resuming from the last checkpoint, as the site does.

Prints only, per invocation, the sequence of line types; then item counts by `retailer` and by `status`, warning codes,
`done.retryAfterMs`, the final `done.state`'s key names and boolean flags, the elapsed time and the lengths of Kobo
sync tokens. Never a token, cookie, title or other response value, with one exception: `--show-ids` prints
`key → ebookAsin/audiobookIsbn` for `found` match outcomes (public catalog data; use it only with public-title
queries).

`--anonymous` sends no tokens. `--then-incremental` (kindle.library and kobo.library only) runs the op a second time
in memory, with `since` = the first item's ASIN (Kindle) or `syncToken` = the final `done.state.syncToken` (Kobo), and
prints both runs' item counts and the second run's `incremental`, never the ASIN or token.

An Amazon refresh stays in memory. A Kobo refresh is refused (it would rotate the desktop app's refresh token): the
run stops instead.
"""

import argparse
import asyncio
import json
import sys
import time
from collections import Counter
from collections.abc import Mapping
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, get_args

import httpx

import dogear_proxy.ops  # noqa: F401 -- registers the ops
from dogear_proxy.http_client import DisallowedRequest, HttpClient
from dogear_proxy.ops.registry import OpSpec, lookup
from dogear_proxy.retailers import kobo
from dogear_proxy.schemas import Locale, OpRequest, Provider
from dogear_proxy.stream import OpError, run_op

APP_DIR = Path.home() / "Library" / "Application Support" / "TBR Deal Finder"
BUDGET_S = 300.0
MAX_INVOCATIONS = 200
KOBO_REFRESH_PATH = "/v1/auth/refresh"
INCREMENTAL_OPS = ("kindle.library", "kobo.library")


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


def _tokens(provider: Provider) -> tuple[Locale, dict[str, Any]]:
    """The provider's tokens in the browser's (camelCase) shape, built from the desktop app's files, and the locale
    they belong to."""
    try:
        if provider == "amazon":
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
        if provider == "chirp":
            return "us", {"token": _load("chirp")["data"]["signIn"]["user"]["token"]}
        if provider == "librofm":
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
KOBO_REFRESH_REFUSED: list[bool] = []


class GuardedHttpClient(HttpClient):
    """Refuses Kobo's token refresh (whatever code path asks for it) and measures Kobo sync-token lengths."""

    async def request(self, method: str, url: str, **kwargs: Any) -> httpx.Response:
        parsed = httpx.URL(url)
        if parsed.host == kobo.STORE_HOST and parsed.path == KOBO_REFRESH_PATH:
            KOBO_REFRESH_REFUSED.append(True)
            raise DisallowedRequest("kobo refresh refused by try_op")
        response = await super().request(method, url, **kwargs)
        token = response.headers.get("x-kobo-synctoken")
        if token is not None:
            SYNC_TOKEN_LENGTHS.append(len(token))
        return response


@dataclass
class Invocation:
    types: list[str] = field(default_factory=list)
    checkpoint: str | None = None
    done: dict[str, Any] | None = None
    error: dict[str, Any] | None = None


@dataclass
class RunResult:
    """Totals over every invocation of one run. Values stay in memory; only counts are printed."""

    retailers: Counter[str] = field(default_factory=Counter)
    statuses: Counter[str] = field(default_factory=Counter)
    warnings: Counter[str] = field(default_factory=Counter)
    found_ids: list[tuple[str, str]] = field(default_factory=list)
    first_asin: str | None = None
    final_state: dict[str, Any] | None = None
    retry_after_ms: list[int] = field(default_factory=list)
    items: int = 0
    invocations: int = 0
    ok: bool = True


def _record_item(data: Mapping[str, Any], result: RunResult) -> None:
    result.items += 1
    if isinstance(data.get("retailer"), str):
        result.retailers[data["retailer"]] += 1
    if isinstance(data.get("status"), str):
        result.statuses[data["status"]] += 1
    if result.first_asin is None and isinstance(data.get("ebookAsin"), str):
        result.first_asin = data["ebookAsin"]
    if data.get("status") == "found":
        found = data.get("ebookAsin") or data.get("audiobookIsbn")
        result.found_ids.append((str(data.get("key")), str(found)))


async def _invoke(
    spec: OpSpec,
    locale: Locale,
    args: dict[str, Any],
    tokens: dict[str, Any] | None,
    cursor: str | None,
    result: RunResult,
) -> Invocation:
    invocation = Invocation()
    provided: dict[Provider, dict[str, Any]] = (
        {spec.provider: tokens} if spec.provider is not None and tokens is not None else {}
    )
    req = OpRequest(op=spec.name, v=spec.version, locale=locale, cursor=cursor, args=args, tokens=provided)
    async for chunk in run_op(spec, req, GuardedHttpClient, budget_s=BUDGET_S):
        line = json.loads(chunk)
        kind = line["type"]
        invocation.types.append(kind)
        if kind == "item":
            _record_item(line["data"], result)
        elif kind == "warning":
            result.warnings[str(line["code"])] += 1
        elif kind == "checkpoint":
            invocation.checkpoint = line["cursor"]
        elif kind == "tokens" and tokens is not None:
            tokens.clear()
            tokens.update(line["tokens"])  # in memory only, as the browser would store them
        elif kind == "done":
            invocation.done = line
        elif kind == "error":
            invocation.error = line
    return invocation


async def run(
    op_name: str, spec: OpSpec, locale: Locale, args: dict[str, Any], tokens: dict[str, Any] | None, label: str
) -> RunResult:
    """Run the op to its end, resuming from the last checkpoint while `done.state.more` is set."""
    result = RunResult()
    cursor: str | None = None
    while True:
        result.invocations += 1
        inv = await _invoke(spec, locale, args, tokens, cursor, result)
        if KOBO_REFRESH_REFUSED:
            raise Stop(
                "Kobo rejected the saved access token (401). Not refreshing: that would rotate the desktop app's "
                "refresh token. Open the desktop app so it refreshes its Kobo sign-in, then rerun."
            )
        if inv.error is not None:
            err = inv.error
            print(f"{label} invocation {result.invocations}: {_compress(inv.types)}")
            print(f"{label}: error {err['code']} (retryable {err['retryable']}): {err['message']}")
            result.ok = False
            return result
        done = inv.done or {}
        print(f"{label} invocation {result.invocations}: {_compress(inv.types)}")
        if isinstance(done.get("retryAfterMs"), int):
            result.retry_after_ms.append(done["retryAfterMs"])
        state = done.get("state")
        result.final_state = state if isinstance(state, dict) else None
        if not (result.final_state and result.final_state.get("more")):
            return result
        cursor = inv.checkpoint or cursor
        if cursor is None or result.invocations >= MAX_INVOCATIONS:
            print(f"{label}: stopped: done.state.more without a checkpoint to resume from, or too many invocations")
            result.ok = False
            return result


def _summary(label: str, result: RunResult, elapsed: float, show_ids: bool) -> None:
    by_retailer = ", ".join(f"{name} {count}" for name, count in sorted(result.retailers.items())) or "none"
    by_status = ", ".join(f"{name} {count}" for name, count in sorted(result.statuses.items())) or "none"
    print(f"{label}: {result.items} items in {elapsed:.1f}s over {result.invocations} invocation(s)")
    print(f"{label}: by retailer: {by_retailer}; by status: {by_status}")
    if result.warnings:
        print(f"{label}: warnings: {', '.join(f'{c} ×{n}' for c, n in sorted(result.warnings.items()))}")
    if result.retry_after_ms:
        print(f"{label}: done.retryAfterMs: {result.retry_after_ms}")
    if result.final_state is not None:
        flags = {k: v for k, v in result.final_state.items() if isinstance(v, bool)}  # booleans only, never values
        print(f"{label}: done.state keys: {sorted(result.final_state)}; flags: {flags}")
    if result.final_state is not None and "syncToken" in result.final_state:
        print(f"{label}: done state has a sync token: {result.final_state['syncToken'] is not None}")
    if show_ids:
        for key, found in result.found_ids:
            print(f"{label}: {key} → {found}")


def _incremental_args(op_name: str, args: dict[str, Any], first: RunResult) -> dict[str, Any] | None:
    if op_name == "kindle.library":
        return None if first.first_asin is None else {**args, "since": first.first_asin}
    token = (first.final_state or {}).get("syncToken")
    return None if not isinstance(token, str) or not token else {**args, "syncToken": token}


async def main_async(options: argparse.Namespace) -> int:
    op_name: str = options.op
    try:
        spec = lookup(op_name, 1)
    except OpError:
        print(f"{op_name}: unknown op")
        return 2
    if options.then_incremental and op_name not in INCREMENTAL_OPS:
        print(f"--then-incremental is not supported for {op_name}")
        return 2
    try:
        args = json.loads(options.args) if options.args else {}
    except ValueError:
        args = None
    if not isinstance(args, dict):
        print(f"{op_name}: --args must be a JSON object")
        return 2

    tokens: dict[str, Any] | None = None
    locale: Locale = "us"
    if spec.provider is not None and not options.anonymous:
        locale, tokens = _tokens(spec.provider)
    if options.locale:
        locale = options.locale

    started = time.monotonic()
    first = await run(op_name, spec, locale, args, tokens, op_name)
    _summary(op_name, first, time.monotonic() - started, options.show_ids)
    if SYNC_TOKEN_LENGTHS:
        print(f"{op_name}: x-kobo-synctoken lengths {SYNC_TOKEN_LENGTHS} (max {max(SYNC_TOKEN_LENGTHS)})")
    if not first.ok:
        return 1
    if not options.then_incremental:
        return 0

    second_args = _incremental_args(op_name, args, first)
    if second_args is None:
        print(f"{op_name}: the first run gave nothing to continue from (no item ASIN or sync token); no second run")
        return 1
    label = f"{op_name} (incremental)"
    started = time.monotonic()
    second = await run(op_name, spec, locale, second_args, tokens, label)
    _summary(label, second, time.monotonic() - started, options.show_ids)
    incremental = (second.final_state or {}).get("incremental")
    print(f"{op_name}: first run {first.items} items, second run {second.items} items, incremental {incremental}")
    return 0 if second.ok else 1


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=(__doc__ or "").split("\n\n")[0])
    parser.add_argument("op", help="a registered op, such as kindle.library")
    parser.add_argument("--args", help="the op's args as a JSON object (default {})")
    parser.add_argument("--locale", choices=get_args(Locale), help="default: the sign-in's locale, else us")
    parser.add_argument("--anonymous", action="store_true", help="send no tokens")
    parser.add_argument("--show-ids", action="store_true", help="print key → id for found match outcomes")
    parser.add_argument("--then-incremental", action="store_true", help="kindle.library and kobo.library only")
    return parser


def main() -> int:
    options = _parser().parse_args()
    try:
        return asyncio.run(main_async(options))
    except Stop as exc:
        print(f"{options.op}: stopped: {exc}")
        return 1
    except KeyboardInterrupt:
        print(f"{options.op}: interrupted")
        return 130
    except Exception as exc:  # noqa: BLE001 -- never print a traceback: messages could carry response values
        print(f"{options.op}: failed: {type(exc).__name__}")
        return 1


if __name__ == "__main__":
    sys.exit(main())
