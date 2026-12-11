"""Libro.fm sign-in, ported from the source app's `librofm.py`. Upstream bodies are never surfaced."""

import httpx
from pydantic import SecretStr

from dogear_proxy.http_client import HttpClient
from dogear_proxy.schemas import LibroTokens
from dogear_proxy.stream import OpError

LIBRO_HOST = "libro.fm"
TOKEN_URL = f"https://{LIBRO_HOST}/oauth/token"
LIBRO_HEADERS = {
    "User-Agent": "okhttp/3.14.9",
    "X-LibroFm-Device": "sdk_phone_x86_64",
    "X-LibroFm-OsVer": "Android 11",
    "X-LibroFm-AppVer": "7.6.1",
}
_AUTH_REJECTED = frozenset({400, 401})


async def sign_in(http: HttpClient, username: str, password: SecretStr) -> LibroTokens:
    try:
        resp = await http.request(
            "POST",
            TOKEN_URL,
            headers=LIBRO_HEADERS,
            json={"grant_type": "password", "username": username, "password": password.get_secret_value()},
        )
    except httpx.HTTPError as exc:
        raise OpError("upstream_error", "Libro.fm is unavailable", retryable=True) from exc
    status = resp.status_code
    if status in _AUTH_REJECTED:
        raise OpError("auth_expired", "Libro.fm sign-in failed", upstream_status=status)
    if status != 200:
        raise OpError("upstream_error", "Libro.fm is unavailable", retryable=True, upstream_status=status)
    try:
        return LibroTokens(access_token=str(resp.json()["access_token"]))
    except (ValueError, KeyError, TypeError) as exc:
        raise OpError("upstream_error", "Libro.fm returned an unexpected response", retryable=False) from exc
