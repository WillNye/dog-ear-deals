from typing import Any

import boto3
import httpx
import pytest

from dogear_proxy.app import build_lambda_app
from dogear_proxy.config import Settings


class StubSsm:
    def __init__(self) -> None:
        self.names: list[str] = []

    def get_parameter(self, *, Name: str, WithDecryption: bool = False) -> dict[str, Any]:
        self.names.append(Name)
        values = {
            Settings().ssm_hmac_param: "hmac-key-value",
            Settings().ssm_turnstile_secret_param: "ts-secret",
            Settings().ssm_disabled_param: "false",
        }
        return {"Parameter": {"Value": values[Name]}}


async def test_build_lambda_app_with_stubbed_ssm(monkeypatch: pytest.MonkeyPatch) -> None:
    ssm = StubSsm()
    created: list[tuple[str, dict[str, Any]]] = []

    def fake_boto_client(service: str, **kwargs: Any) -> StubSsm:
        created.append((service, kwargs))
        return ssm

    monkeypatch.setattr(boto3, "client", fake_boto_client)
    monkeypatch.setenv("AWS_REGION", "us-east-2")
    app = build_lambda_app()
    assert created == [("ssm", {"region_name": "us-east-2"})]
    assert len(ssm.names) == 2  # secrets loaded once, at build time

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        health = await client.get("/healthz")
        op = await client.post("/v1/op", json={}, headers={"x-dogear-session": "bogus"})
    assert health.status_code == 200
    assert op.status_code == 401  # real verify_session, real disabled flag (false)
