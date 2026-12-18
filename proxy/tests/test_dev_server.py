"""scripts/dev_server.py: the local proxy for `pnpm dev` and `vite preview` (dev only, never packaged)."""

import importlib.util
import os
from collections.abc import Iterator
from contextlib import contextmanager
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


DEV_VARS = ("ALLOWED_ORIGINS", "TURNSTILE_HOSTNAMES")


@contextmanager
def _dev_environ() -> Iterator[None]:
    """Unset the dev server's variables, and put the whole environment back afterwards: `app()` sets them in
    `os.environ`, and the dev values must not reach any other test."""
    saved = os.environ.copy()
    for name in DEV_VARS:
        os.environ.pop(name, None)
    try:
        yield
    finally:
        os.environ.clear()
        os.environ.update(saved)


@pytest.fixture
def dev_env() -> Iterator[None]:
    with _dev_environ():
        yield


def test_the_environment_is_unchanged_after_the_dev_app_is_built() -> None:
    before = os.environ.copy()
    with _dev_environ():
        _load().app()
        assert os.environ["TURNSTILE_HOSTNAMES"] == "example.com"
    assert os.environ == before
    for name in DEV_VARS:
        assert os.environ.get(name) == before.get(name)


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


def test_an_unknown_parameter_name_says_what_to_do(dev_env: None) -> None:
    with pytest.raises(KeyError, match="SSM_.*_PARAM"):
        _load().DevSSM().get_parameter(Name="/dogear/staging/session-hmac-key")
