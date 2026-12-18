import logging
from typing import Any

import pytest

from dogear_proxy.config import Settings
from dogear_proxy.secrets import DisabledFlag, load_secrets


class FakeSsm:
    def __init__(self, values: dict[str, str], *, fail: bool = False) -> None:
        self.values = values
        self.fail = fail
        self.calls: list[tuple[str, bool]] = []

    def get_parameter(self, *, Name: str, WithDecryption: bool = False) -> dict[str, Any]:
        self.calls.append((Name, WithDecryption))
        if self.fail:
            raise RuntimeError("ssm down SENTINEL")
        return {"Parameter": {"Value": self.values[Name]}}


class Clock:
    def __init__(self) -> None:
        self.now = 100.0

    def __call__(self) -> float:
        return self.now


def test_load_secrets() -> None:
    s = Settings()
    ssm = FakeSsm({s.ssm_hmac_param: "hmac-value", s.ssm_turnstile_secret_param: "ts-secret"})
    secrets = load_secrets(ssm, s)  # type: ignore[arg-type]
    assert secrets.hmac_key == b"hmac-value"
    assert secrets.turnstile_secret == "ts-secret"
    assert all(decrypt for _, decrypt in ssm.calls)


async def test_cache_within_ttl_then_refetch() -> None:
    ssm = FakeSsm({"/p": "false"})
    clock = Clock()
    flag = DisabledFlag(ssm, "/p", clock=clock)  # type: ignore[arg-type]
    assert await flag.is_disabled() is False
    ssm.values["/p"] = "true"
    clock.now += 29
    assert await flag.is_disabled() is False
    assert len(ssm.calls) == 1
    clock.now += 2
    assert await flag.is_disabled() is True
    assert len(ssm.calls) == 2


async def test_fail_open_and_logs_without_details(caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.DEBUG)
    flag = DisabledFlag(FakeSsm({}, fail=True), "/p")  # type: ignore[arg-type]
    assert await flag.is_disabled() is False
    assert "disabled_flag_read_failed" in caplog.text
    assert "SENTINEL" not in caplog.text
