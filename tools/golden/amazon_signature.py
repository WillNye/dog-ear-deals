"""Generate the golden request-signing vector from the source library (audible 0.8.2).

Run ONLY in the source app's venv, from the repo root:
    /Users/will/workspace/tbr-deal-finder/.venv/bin/python tools/golden/amazon_signature.py

Imports nothing from the proxy. The RSA key is generated here and is a throwaway test key.
"""

import json
from datetime import datetime
from pathlib import Path

import audible.auth
import rsa

FIXED = datetime(2026, 1, 2, 3, 4, 5, 678901)


class FrozenDatetime(datetime):
    @classmethod
    def utcnow(cls) -> "FrozenDatetime":  # type: ignore[override]
        return cls(2026, 1, 2, 3, 4, 5, 678901)


def main() -> None:
    _, private = rsa.newkeys(2048)
    key_pem = private.save_pkcs1().decode()
    method, path, body, adp_token = "GET", "/1.0/library?page=1", "", "ADP-TOKEN"

    audible.auth.datetime = FrozenDatetime  # type: ignore[attr-defined]
    headers = audible.auth.sign_request(method, path, body.encode(), adp_token, key_pem)

    out = {
        "note": "throwaway test key, not a secret",
        "key_pem": key_pem,
        "method": method,
        "path": path,
        "body": body,
        "adp_token": adp_token,
        "date": FIXED.isoformat("T") + "Z",
        "headers": headers,
    }
    target = Path(__file__).resolve().parents[2] / "proxy/tests/fixtures/golden/amazon_signature.json"
    target.write_text(json.dumps(out, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
