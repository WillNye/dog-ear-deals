"""SSM-backed secrets (read once per cold start) and the kill switch's disabled flag (cached 30 s)."""

import asyncio
import json
import logging
import time
from collections.abc import Callable
from dataclasses import dataclass
from typing import TYPE_CHECKING

from dogear_proxy.config import Settings

if TYPE_CHECKING:
    from mypy_boto3_ssm import SSMClient

_LOG = logging.getLogger("dogear_proxy")


@dataclass(frozen=True)
class Secrets:
    hmac_key: bytes
    turnstile_secret: str


def load_secrets(ssm: "SSMClient", settings: Settings) -> Secrets:
    def read(name: str) -> str:
        return ssm.get_parameter(Name=name, WithDecryption=True)["Parameter"]["Value"]

    return Secrets(
        hmac_key=read(settings.ssm_hmac_param).encode(),
        turnstile_secret=read(settings.ssm_turnstile_secret_param),
    )


class DisabledFlag:
    """Reads the kill-switch parameter. Fails open: the WAF and concurrency limits stop traffic independently."""

    def __init__(
        self, ssm: "SSMClient", param: str, ttl_s: float = 30.0, clock: Callable[[], float] = time.monotonic
    ) -> None:
        self._ssm = ssm
        self._param = param
        self._ttl_s = ttl_s
        self._clock = clock
        self._value = False
        self._read_at: float | None = None

    async def is_disabled(self) -> bool:
        now = self._clock()
        if self._read_at is not None and now - self._read_at < self._ttl_s:
            return self._value
        try:
            response = await asyncio.to_thread(self._ssm.get_parameter, Name=self._param)
            self._value = response["Parameter"]["Value"].strip().lower() == "true"
        except Exception:  # noqa: BLE001 - fail open; the exception's text must not reach any log
            _LOG.warning(json.dumps({"event": "disabled_flag_read_failed"}))
            self._value = False
        self._read_at = now
        return self._value
