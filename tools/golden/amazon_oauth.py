"""Generate the golden Amazon OAuth sign-in URL vector from the source library (audible 0.8.2).

Run ONLY in the source app's venv, from the repo root:
    /Users/will/workspace/tbr-deal-finder/.venv/bin/python -I tools/golden/amazon_oauth.py

Imports nothing from the proxy or the web app. The verifier and serial are fixed test values, not secrets.
"""

import base64
import json
from pathlib import Path

from audible.login import build_client_id, build_oauth_url

# 32 fixed bytes (0x00..0x1f), base64url without padding: 43 chars, the same shape as a real verifier.
VERIFIER = base64.urlsafe_b64encode(bytes(range(32))).rstrip(b"=")
SERIAL = "0123456789ABCDEF0123456789ABCDEF"


def main() -> None:
    # build_oauth_url(country_code, domain, market_place_id, code_verifier, serial=None, with_username=False)
    # returns (url, serial).
    url, serial = build_oauth_url("us", "com", "AF2M0KC94RCEA", VERIFIER, serial=SERIAL)
    assert serial == SERIAL
    out = {
        "note": "fixed test values, not secrets",
        "verifier": VERIFIER.decode("ascii"),
        "serial": SERIAL,
        "url": url,
        "clientId": build_client_id(SERIAL),
    }
    target = Path(__file__).resolve().parents[2] / "web/src/amazon/fixtures/oauth_golden.json"
    target.write_text(json.dumps(out, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
