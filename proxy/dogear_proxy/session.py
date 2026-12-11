"""Stateless HMAC-signed session tokens: `b64url(payload) "." b64url(hmac_sha256(key, b64url(payload)))`."""

import base64
import binascii
import hashlib
import hmac
import json
import secrets

SESSION_TTL_S = 3600


def _b64(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _unb64(text: str) -> bytes:
    return base64.urlsafe_b64decode(text.encode("ascii") + b"=" * (-len(text) % 4))


def _sign(key: bytes, payload_b64: str) -> str:
    return _b64(hmac.new(key, payload_b64.encode("ascii"), hashlib.sha256).digest())


def issue_session(key: bytes, now_s: float) -> tuple[str, int]:
    """Return the token and its expiry in epoch milliseconds."""
    iat = int(now_s)
    exp = iat + SESSION_TTL_S
    payload = {"sid": secrets.token_hex(16), "iat": iat, "exp": exp}
    payload_b64 = _b64(json.dumps(payload, separators=(",", ":")).encode())
    return f"{payload_b64}.{_sign(key, payload_b64)}", exp * 1000


def verify_session(token: str, key: bytes, now_s: float) -> bool:
    try:
        payload_b64, signature = token.split(".")
        if not hmac.compare_digest(_sign(key, payload_b64).encode(), signature.encode("ascii")):
            return False
        payload = json.loads(_unb64(payload_b64))
        exp = payload["exp"]
        return isinstance(exp, int) and not isinstance(exp, bool) and now_s <= exp
    except (ValueError, KeyError, TypeError, binascii.Error):
        return False
