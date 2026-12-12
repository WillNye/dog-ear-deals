"""The deployed entry point (`build_lambda_app`) with a local stand-in for the SSM client and nothing else."""

from typing import Any

from fastapi import FastAPI

from dogear_proxy.app import build_lambda_app

# Throwaway local values; invoke.py signs its session with the same HMAC key.
LOCAL_HMAC_KEY = "local-test-hmac-key"
VALUES = {
    "/dogear/prod/session-hmac-key": LOCAL_HMAC_KEY,
    "/dogear/prod/turnstile-secret": "local-test-turnstile",
    "/dogear/prod/proxy-disabled": "false",
}


class FakeSSM:
    def get_parameter(self, Name: str, WithDecryption: bool = False) -> dict[str, Any]:
        return {"Parameter": {"Value": VALUES[Name]}}


def app() -> FastAPI:
    return build_lambda_app(ssm=FakeSSM())  # type: ignore[arg-type]  # duck-typed stand-in for boto3's client
