"""Run the proxy locally for the web app's dev server (`pnpm dev`) and `vite preview`. Dev only.

Usage (from proxy/): uv run python scripts/dev_server.py [--port 8000]

The deployed entry point (`build_lambda_app`) with an in-memory stand-in for SSM, nothing else changed:
- Turnstile is verified against Cloudflare with its published test secret, which always passes and reports the
  hostname `example.com`; that is the only hostname accepted. Pair it with the test site key in web/.env.development.
- The session HMAC key is random per start, so sessions from an earlier run are refused.
- CORS allows the Vite dev server (5173) and `vite preview` (4173) on localhost.
- Retailer requests go out from this machine. Nothing is logged about requests: uvicorn's access log stays off.

The Lambda never imports this file (proxy/scripts is not packaged).
"""

import argparse
import os
import secrets
from typing import Any

import uvicorn
from fastapi import FastAPI

from dogear_proxy.app import build_lambda_app

# Cloudflare's published Turnstile test secret ("always passes"): not a credential.
TURNSTILE_TEST_SECRET = "1x0000000000000000000000000000000AA"
TURNSTILE_TEST_HOSTNAME = "example.com"
DEV_ORIGINS = "http://localhost:5173,http://localhost:4173"

_VALUES = {
    "/dogear/prod/session-hmac-key": secrets.token_hex(32),
    "/dogear/prod/turnstile-secret": TURNSTILE_TEST_SECRET,
    "/dogear/prod/proxy-disabled": "false",
}


class DevSSM:
    def get_parameter(self, Name: str, WithDecryption: bool = False) -> dict[str, Any]:
        if Name not in _VALUES:
            raise KeyError(
                f"dev_server has no value for SSM parameter {Name!r}: unset SSM_HMAC_PARAM, SSM_TURNSTILE_SECRET_PARAM "
                f"and SSM_DISABLED_PARAM (it serves only {', '.join(sorted(_VALUES))})"
            )
        return {"Parameter": {"Value": _VALUES[Name]}}


def app() -> FastAPI:
    """The uvicorn factory. Settings come from the environment as deployed; unset ones get the dev values above."""
    os.environ.setdefault("ALLOWED_ORIGINS", DEV_ORIGINS)
    os.environ.setdefault("TURNSTILE_HOSTNAMES", TURNSTILE_TEST_HOSTNAME)
    return build_lambda_app(ssm=DevSSM())  # type: ignore[arg-type]  # duck-typed stand-in for boto3's client


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--port", type=int, default=8000)
    port = parser.parse_args().port
    uvicorn.run(app, factory=True, host="127.0.0.1", port=port, access_log=False)


if __name__ == "__main__":
    main()
