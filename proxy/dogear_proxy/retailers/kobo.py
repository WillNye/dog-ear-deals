"""Kobo device pairing and token refresh, ported from the source app's `kobo.py`. Upstream bodies are never
surfaced. The proxy is stateless: the device identity comes in as args and goes back out in the result."""

import base64
import html
import re
import secrets
import string
import urllib.parse
from dataclasses import dataclass

import httpx

from dogear_proxy.http_client import HttpClient
from dogear_proxy.schemas import KoboTokens
from dogear_proxy.stream import OpError

STORE_HOST = "storeapi.kobo.com"
AUTH_HOST = "auth.kobobooks.com"
KOBO_HOSTS = frozenset({AUTH_HOST, STORE_HOST})
STORE_API = f"https://{STORE_HOST}"
AUTH_BASE = f"https://{AUTH_HOST}"
AFFILIATE = "Kobo"
APP_VERSION = "10.8.2.39915"
# Pair as the Android app (...4000), not an e-reader (...0373): e-reader pairings get no audiobooks from search.
PLATFORM_ID = "00000000-0000-0000-0000-000000004000"
DEVICE_OS = "Android"
DEVICE_OS_VERSION = "34"
USER_AGENT = (
    "Mozilla/5.0 (Linux; U; Android 2.0; en-us;) AppleWebKit/538.1 "
    "(KHTML, like Gecko) Version/4.0 Mobile Safari/538.1 "
    "(Kobo Touch 0373/4.38.23171)"
)

_AUTH_REJECTED = frozenset({401, 403})
_HEADERS = {"User-Agent": USER_AGENT}


@dataclass(frozen=True)
class Activation:
    poll_url: str
    activation_url: str
    code: str
    device_id: str
    serial_number: str


@dataclass(frozen=True)
class PolledUser:
    user_key: str
    user_id: str
    user_email: str


def random_hex(length: int) -> str:
    return "".join(secrets.choice(string.hexdigits) for _ in range(length)).lower()


def is_allowed_poll_url(url: str) -> bool:
    """True only for an https URL on a Kobo host (default port, no credentials)."""
    try:
        parsed = urllib.parse.urlparse(url)
        port = parsed.port
    except ValueError:
        return False
    return (
        parsed.scheme == "https"
        and parsed.hostname in KOBO_HOSTS
        and port in (None, 443)
        and parsed.username is None
        and parsed.password is None
    )


def _client_key() -> str:
    return base64.b64encode(PLATFORM_ID.encode()).decode()


def _unavailable(status: int | None = None) -> OpError:
    return OpError("upstream_error", "Kobo is unavailable", retryable=True, upstream_status=status)


def _unexpected() -> OpError:
    return OpError("upstream_error", "Kobo returned an unexpected response", retryable=False)


def _raise_for(status: int, *, auth_message: str) -> None:
    if status in _AUTH_REJECTED:
        raise OpError("auth_expired", auth_message, upstream_status=status)
    if status == 429 or status >= 500:
        raise _unavailable(status)
    raise OpError("upstream_error", "Kobo rejected the request", retryable=False, upstream_status=status)


async def _send(http: HttpClient, method: str, url: str, **kwargs: object) -> httpx.Response:
    try:
        return await http.request(method, url, **kwargs)  # type: ignore[arg-type]
    except httpx.HTTPError as exc:
        raise _unavailable() from exc


async def activate_start(http: HttpClient, device_id: str | None, serial_number: str | None) -> Activation:
    device_id = device_id or random_hex(64)
    serial_number = serial_number or random_hex(32)
    resp = await _send(
        http,
        "GET",
        f"{AUTH_BASE}/ActivateOnWeb",
        params={
            "pwspid": PLATFORM_ID,
            "wsa": AFFILIATE,
            "pwsdid": device_id,
            "pwsav": APP_VERSION,
            "pwsdm": PLATFORM_ID,
            "pwspos": DEVICE_OS,
            "pwspov": DEVICE_OS_VERSION,
        },
        headers=_HEADERS,
    )
    if resp.status_code != 200:
        _raise_for(resp.status_code, auth_message="Kobo activation failed")
    body = resp.text
    poll_match = re.search(r'data-poll-endpoint="([^"]+)"', body)
    start_match = re.search(r"qrcodegenerator/generate\?url=([^\"'&]+)", body)
    code_match = re.search(r"qrcodegenerator/generate.+?%26code%3D(\d+)", body)
    if not (poll_match and start_match and code_match):
        raise OpError("upstream_error", "Kobo changed its activation page", retryable=False)
    return Activation(
        poll_url=f"{AUTH_BASE}{html.unescape(poll_match.group(1))}",
        activation_url=urllib.parse.unquote(start_match.group(1)),
        code=code_match.group(1),
        device_id=device_id,
        serial_number=serial_number,
    )


async def poll_activation(http: HttpClient, poll_url: str) -> PolledUser | None:
    """One poll. None means still pending, which (as in the source) includes any non-2xx or unparseable reply."""
    resp = await _send(http, "POST", poll_url, headers=_HEADERS)
    if not resp.is_success:
        return None
    try:
        data = resp.json()
        if data.get("Status") != "Complete":
            return None
        query = urllib.parse.parse_qs(urllib.parse.urlparse(data.get("RedirectUrl", "")).query)
        return PolledUser(user_key=query["userKey"][0], user_id=query["userId"][0], user_email=query["email"][0])
    except (ValueError, AttributeError, TypeError, KeyError):
        return None


async def authenticate_device(http: HttpClient, device_id: str, serial_number: str, user: PolledUser) -> KoboTokens:
    resp = await _send(
        http,
        "POST",
        f"{STORE_API}/v1/auth/device",
        json={
            "AffiliateName": AFFILIATE,
            "AppVersion": APP_VERSION,
            "ClientKey": _client_key(),
            "DeviceId": device_id,
            "PlatformId": PLATFORM_ID,
            "SerialNumber": serial_number,
            "UserKey": user.user_key,
        },
        headers=_HEADERS,
    )
    if resp.status_code != 200:
        _raise_for(resp.status_code, auth_message="Kobo sign-in failed")
    try:
        data = resp.json()
        if data.get("TokenType") != "Bearer":
            raise _unexpected()
        return KoboTokens(
            device_id=device_id,
            serial_number=serial_number,
            access_token=str(data["AccessToken"]),
            refresh_token=data.get("RefreshToken"),
            user_key=str(data.get("UserKey") or user.user_key),
            user_id=user.user_id,
            user_email=user.user_email,
        )
    except (ValueError, AttributeError, TypeError, KeyError) as exc:
        raise _unexpected() from exc


async def refresh_access_token(http: HttpClient, tokens: KoboTokens) -> KoboTokens:
    if not tokens.refresh_token:
        raise OpError("auth_expired", "Kobo session expired")
    resp = await _send(
        http,
        "POST",
        f"{STORE_API}/v1/auth/refresh",
        json={
            "AppVersion": APP_VERSION,
            "ClientKey": _client_key(),
            "PlatformId": PLATFORM_ID,
            "RefreshToken": tokens.refresh_token,
        },
        headers={**_HEADERS, "Authorization": f"Bearer {tokens.access_token}"},
    )
    if resp.status_code != 200:
        _raise_for(resp.status_code, auth_message="Kobo session expired")
    try:
        data = resp.json()
        if data.get("TokenType") != "Bearer":
            raise _unexpected()
        return tokens.model_copy(
            update={
                "access_token": str(data["AccessToken"]),
                "refresh_token": data.get("RefreshToken") or tokens.refresh_token,
            }
        )
    except (ValueError, AttributeError, TypeError, KeyError) as exc:
        raise _unexpected() from exc
