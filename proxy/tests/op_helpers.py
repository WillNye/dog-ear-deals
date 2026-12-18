"""Shared helpers for op tests: a fake clock, running an op through `run_op`, line filters, fake tokens and fixtures.

Import as `from op_helpers import ...` (tests/ is on sys.path, like `conftest`)."""

import base64
import json
from pathlib import Path
from typing import Any

from pydantic import BaseModel

from dogear_proxy.http_client import HttpClient
from dogear_proxy.ops.registry import lookup
from dogear_proxy.schemas import OpRequest
from dogear_proxy.stream import run_op

FIXTURES = Path(__file__).resolve().parent / "fixtures"
KEY_PEM = json.loads((FIXTURES / "golden/amazon_signature.json").read_text())["key_pem"]
FAR_FUTURE_MS = 9_999_999_999_999

AMAZON_TOKENS: dict[str, Any] = {
    "locale": "us",
    "adpToken": "FAKE-ADP-TOKEN",
    "devicePrivateKey": KEY_PEM,
    "accessToken": "Atna|FAKE-OLD",
    "accessTokenExpiresMs": FAR_FUTURE_MS,
    "refreshToken": "Atnr|FAKE-REFRESH",
    "websiteCookies": {"session-id": "FAKE-SESSION-ID"},
    "storeAuthenticationCookie": None,
    "deviceSerial": "0123456789ABCDEF0123456789ABCDEF",
}
CHIRP_TOKENS: dict[str, Any] = {"token": "FAKE-CHIRP-TOKEN"}
LIBRO_TOKENS: dict[str, Any] = {"accessToken": "FAKE-LIBRO-TOKEN"}
KOBO_TOKENS: dict[str, Any] = {
    "deviceId": "0123456789abcdef" * 4,
    "serialNumber": "fedcba9876543210" * 2,
    "accessToken": "FAKE-KOBO-ACCESS",
    "refreshToken": "FAKE-KOBO-REFRESH",
    "userKey": "FAKE-USER-KEY",
    "userId": "FAKE-USER-ID",
}


class FakeTime:
    """Injected clock and sleep: sleeping only advances the clock, and every wait is recorded."""

    def __init__(self, now: float = 0.0) -> None:
        self.now = now
        self.sleeps: list[float] = []

    def clock(self) -> float:
        return self.now

    async def sleep(self, seconds: float) -> None:
        self.sleeps.append(seconds)
        self.now += seconds


async def run_lines(
    op: str,
    provider: str | None,
    tokens: dict[str, Any] | None,
    *,
    args: dict[str, Any],
    cursor: str | None = None,
    locale: str = "us",
    time: FakeTime | None = None,
) -> list[dict[str, Any]]:
    """Run registered op `op` (v1) through `run_op` on a fake clock and return its decoded NDJSON lines."""
    time = time or FakeTime()
    req = OpRequest.model_validate(
        {
            "op": op,
            "v": 1,
            "locale": locale,
            "cursor": cursor,
            "args": args,
            "tokens": {provider: tokens} if provider and tokens is not None else {},
        }
    )
    chunks = [c async for c in run_op(lookup(op, 1), req, HttpClient, clock=time.clock, sleep=time.sleep)]
    return [json.loads(c) for c in chunks]


def types(lines: list[dict[str, Any]]) -> list[str]:
    return [line["type"] for line in lines]


def items(lines: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return [line["data"] for line in lines if line["type"] == "item"]


def warnings(lines: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return [line for line in lines if line["type"] == "warning"]


def checkpoints(lines: list[dict[str, Any]]) -> list[str]:
    return [line["cursor"] for line in lines if line["type"] == "checkpoint"]


def decode_b64_json(cursor: str) -> Any:
    return json.loads(base64.urlsafe_b64decode(cursor + "=" * (-len(cursor) % 4)))


def fixture(retailer: str, name: str) -> Any:
    """`tests/fixtures/<retailer>/<name>.json` (the `.json` suffix is optional)."""
    filename = name if name.endswith(".json") else f"{name}.json"
    return json.loads((FIXTURES / retailer / filename).read_text(encoding="utf-8"))


def assert_valid(lines: list[dict[str, Any]], model: type[BaseModel]) -> None:
    """Every item line's data validates against `model`."""
    for data in items(lines):
        model.model_validate(data)
