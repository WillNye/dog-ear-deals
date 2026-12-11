import base64
import json

from dogear_proxy.session import issue_session, verify_session

KEY = b"k" * 32
NOW = 1_800_000_000.0


def _payload(token: str) -> dict[str, object]:
    part = token.split(".")[0]
    return json.loads(base64.urlsafe_b64decode(part + "=" * (-len(part) % 4)))  # type: ignore[no-any-return]


def test_round_trip() -> None:
    token, _ = issue_session(KEY, NOW)
    assert verify_session(token, KEY, NOW + 10)
    assert "=" not in token


def test_expired_rejected() -> None:
    token, _ = issue_session(KEY, NOW)
    exp = int(_payload(token)["exp"])  # type: ignore[call-overload]
    assert verify_session(token, KEY, exp)
    assert not verify_session(token, KEY, exp + 1)


def test_tampered_payload_rejected() -> None:
    token, _ = issue_session(KEY, NOW)
    other, _ = issue_session(KEY, NOW + 5)
    forged = other.split(".")[0] + "." + token.split(".")[1]
    assert not verify_session(forged, KEY, NOW)


def test_wrong_key_rejected() -> None:
    token, _ = issue_session(KEY, NOW)
    assert not verify_session(token, b"z" * 32, NOW)


def test_ttl_is_3600() -> None:
    token, expires_at_ms = issue_session(KEY, NOW)
    payload = _payload(token)
    assert payload["exp"] - payload["iat"] == 3600  # type: ignore[operator]
    assert expires_at_ms == (int(NOW) + 3600) * 1000
    assert len(str(payload["sid"])) == 32


def test_garbage_rejected() -> None:
    for junk in ("", "a", "a.b", "...", "\xff.\xff", "e30.e30"):
        assert not verify_session(junk, KEY, NOW)
