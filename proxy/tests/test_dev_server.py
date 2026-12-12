"""scripts/dev_server.py: the local proxy for `pnpm dev` and `vite preview` (dev only, never packaged)."""

import importlib.util
import os
from pathlib import Path
from types import ModuleType

import pytest
from fastapi.testclient import TestClient

SCRIPT = Path(__file__).resolve().parent.parent / "scripts" / "dev_server.py"


def _load() -> ModuleType:
    spec = importlib.util.spec_from_file_location("dev_server_under_test", SCRIPT)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@pytest.fixture
def dev_env(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("ALLOWED_ORIGINS", raising=False)
    monkeypatch.delenv("TURNSTILE_HOSTNAMES", raising=False)


@pytest.mark.parametrize("origin", ["http://localhost:5173", "http://localhost:4173"])
def test_allows_the_vite_dev_and_preview_origins(dev_env: None, origin: str) -> None:
    client = TestClient(_load().app())
    resp = client.options(
        "/v1/op",
        headers={
            "Origin": origin,
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "content-type,x-dogear-session,x-amz-content-sha256",
        },
    )
    assert resp.status_code == 200
    assert resp.headers["access-control-allow-origin"] == origin


def test_accepts_only_the_turnstile_test_hostname_and_a_fresh_session_key(dev_env: None) -> None:
    first, second = _load(), _load()
    first.app()
    assert os.environ["TURNSTILE_HOSTNAMES"] == "example.com"
    assert first.DevSSM().get_parameter(Name="/dogear/prod/turnstile-secret")["Parameter"]["Value"].startswith("1x0")
    key = "/dogear/prod/session-hmac-key"
    assert first.DevSSM().get_parameter(Name=key) != second.DevSSM().get_parameter(Name=key)
