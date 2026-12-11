"""Chirp sign-in, ported from the source app's `chirp.py` `_sign_in`. Upstream bodies are never surfaced."""

import httpx
from pydantic import SecretStr

from dogear_proxy.http_client import HttpClient
from dogear_proxy.schemas import ChirpTokens
from dogear_proxy.stream import OpError

CHIRP_UA = "ChirpBooks/5.20.2 (Android)"  # the version is load-bearing: it is what fixed sign-in upstream
CHIRP_HOST = "api.chirpbooks.com"
CHIRP_URL = f"https://{CHIRP_HOST}/api/graphql"
AUTH_ERROR_CODES = frozenset({"token_invalid", "unauthorized"})

_SIGN_IN_QUERY = (
    "mutation signIn($email: String!, $password: String!) "
    "{ signIn(email: $email, password: $password) { user { id token webToken email } } }"
)
_AUTH_REJECTED = frozenset({400, 401, 403})
_FAILED = "Chirp sign-in failed"


def _unavailable() -> OpError:
    return OpError("upstream_error", "Chirp is unavailable", retryable=True)


async def sign_in(http: HttpClient, email: str, password: SecretStr) -> ChirpTokens:
    try:
        resp = await http.request(
            "POST",
            CHIRP_URL,
            headers={"Accept": "application/json", "Content-Type": "application/json", "User-Agent": CHIRP_UA},
            json={
                "query": _SIGN_IN_QUERY,
                "variables": {"email": email, "password": password.get_secret_value()},
            },
        )
    except httpx.HTTPError as exc:
        raise _unavailable() from exc
    status = resp.status_code
    if status in _AUTH_REJECTED:
        raise OpError("auth_expired", _FAILED, upstream_status=status)
    if status != 200:
        raise OpError("upstream_error", "Chirp is unavailable", retryable=True, upstream_status=status)
    try:
        payload = resp.json()
        if not isinstance(payload, dict):
            raise TypeError("unexpected payload")
        errors = payload.get("errors") or []
        codes = {e.get("code") for e in errors if isinstance(e, dict)}
        if codes & AUTH_ERROR_CODES:
            raise OpError("auth_expired", _FAILED, upstream_status=status)
        data = payload.get("data")
        sign_in_data = data.get("signIn") if isinstance(data, dict) else None
        user = sign_in_data.get("user") if isinstance(sign_in_data, dict) else None
        token = user.get("token") if isinstance(user, dict) else None
        if token:
            return ChirpTokens(token=str(token))
        if errors:  # a rejected sign-in with an error code we don't list
            raise OpError("auth_expired", _FAILED, upstream_status=status)
    except (ValueError, TypeError, AttributeError) as exc:
        raise OpError("upstream_error", "Chirp returned an unexpected response", retryable=False) from exc
    raise OpError("upstream_error", "Chirp returned an unexpected response", retryable=False)
