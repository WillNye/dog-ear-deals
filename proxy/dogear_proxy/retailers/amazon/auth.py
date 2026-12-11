"""Amazon device registration, token refresh and request signing, ported from the `audible` 0.8.2 library
(register.py and auth.py) as the "Audible for iPhone" app. Upstream error bodies are never surfaced."""

import base64
import time
from collections.abc import Callable
from datetime import datetime
from typing import Any

import httpx
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding, rsa

from dogear_proxy.http_client import HttpClient
from dogear_proxy.retailers.amazon.locales import AMAZON_LOCALES
from dogear_proxy.schemas import AmazonTokens
from dogear_proxy.stream import OpError

REFRESH_THRESHOLD_MS = 300_000
APP_VERSION = "3.56.2"
DEVICE_TYPE = "A2CZJZGLK2JJVM"

_AUTH_REJECTED = frozenset({400, 401, 403})


def sign_request(
    method: str, path_and_query: str, body: str, adp_token: str, private_key_pem: str, now: datetime
) -> dict[str, str]:
    """Signed headers for an Audible/Amazon API request. `now` is naive UTC; the date keeps microseconds."""
    date = now.isoformat("T") + "Z"
    data = f"{method}\n{path_and_query}\n{date}\n{body}\n{adp_token}"
    key = serialization.load_pem_private_key(private_key_pem.encode("utf-8"), password=None)
    if not isinstance(key, rsa.RSAPrivateKey):
        raise TypeError("device private key is not an RSA key")
    signature = key.sign(data.encode(), padding.PKCS1v15(), hashes.SHA256())
    return {
        "x-adp-token": adp_token,
        "x-adp-alg": "SHA256withRSA:1.0",
        "x-adp-signature": f"{base64.b64encode(signature).decode()}:{date}",
    }


def _client_id(serial: str) -> str:
    return (serial.encode() + b"#" + DEVICE_TYPE.encode()).hex()


def _raise_for(resp: httpx.Response, *, auth_message: str) -> None:
    """Map a non-success status to an OpError. Never reads the body."""
    status = resp.status_code
    if status in _AUTH_REJECTED:
        raise OpError("auth_expired", auth_message, upstream_status=status)
    raise OpError("upstream_error", "Amazon is unavailable", retryable=True, upstream_status=status)


async def _post(http: HttpClient, url: str, **kwargs: Any) -> httpx.Response:
    try:
        return await http.request("POST", url, **kwargs)
    except httpx.HTTPError as exc:
        raise OpError("upstream_error", "Amazon is unavailable", retryable=True) from exc


async def register(
    http: HttpClient,
    *,
    code: str,
    code_verifier: str,
    domain: str,
    serial: str,
    clock: Callable[[], float] = time.time,
) -> AmazonTokens:
    """Register a virtual Audible device with the authorization code from the browser sign-in."""
    locale = next((key for key, value in AMAZON_LOCALES.items() if value.domain == domain), None)
    if locale is None:
        raise OpError("bad_request", "unsupported locale")
    body = {
        "requested_token_type": ["bearer", "mac_dms", "website_cookies", "store_authentication_cookie"],
        "cookies": {"website_cookies": [], "domain": f".amazon.{domain}"},
        "registration_data": {
            "domain": "Device",
            "app_version": APP_VERSION,
            "device_serial": serial,
            "device_type": DEVICE_TYPE,
            "device_name": "%FIRST_NAME%%FIRST_NAME_POSSESSIVE_STRING%%DUPE_STRATEGY_1ST%Audible for iPhone",
            "os_version": "15.0.0",
            "software_version": "35602678",
            "device_model": "iPhone",
            "app_name": "Audible",
        },
        "auth_data": {
            "client_id": _client_id(serial),
            "authorization_code": code,
            "code_verifier": code_verifier,
            "code_algorithm": "SHA-256",
            "client_domain": "DeviceLegacy",
        },
        "requested_extensions": ["device_info", "customer_info"],
    }
    resp = await _post(http, f"https://api.amazon.{domain}/auth/register", json=body)
    if resp.status_code != 200:
        _raise_for(resp, auth_message="Amazon sign-in failed")
    try:
        success = resp.json()["response"]["success"]
        tokens = success["tokens"]
        bearer = tokens["bearer"]
        website_cookies = {c["Name"]: c["Value"].replace('"', "") for c in tokens["website_cookies"]}
        device_info = success.get("extensions", {}).get("device_info", {})
        return AmazonTokens(
            locale=locale,
            adp_token=tokens["mac_dms"]["adp_token"],
            device_private_key=tokens["mac_dms"]["device_private_key"],
            access_token=bearer["access_token"],
            access_token_expires_ms=int(clock() * 1000) + int(bearer["expires_in"]) * 1000,
            refresh_token=bearer["refresh_token"],
            website_cookies=website_cookies,
            store_authentication_cookie=tokens["store_authentication_cookie"],
            device_serial=serial,
            device_name=device_info.get("device_name"),
        )
    except (KeyError, TypeError, ValueError, AttributeError) as exc:
        raise OpError("upstream_error", "Amazon returned an unexpected response", retryable=False) from exc


async def deregister(http: HttpClient, tokens: AmazonTokens) -> None:
    """Deregister the device. Raises `auth_expired` on 400/401/403; the caller decides whether that is fine."""
    domain = AMAZON_LOCALES[tokens.locale].domain
    resp = await _post(
        http,
        f"https://api.amazon.{domain}/auth/deregister",
        json={"deregister_all_existing_accounts": False},
        headers={"Authorization": f"Bearer {tokens.access_token}"},
    )
    if resp.status_code != 200:
        _raise_for(resp, auth_message="Amazon rejected the request")


async def ensure_fresh(http: HttpClient, tokens: AmazonTokens, now_ms: int) -> AmazonTokens | None:
    """Refresh the access token when it expires in under five minutes. Returns new tokens, or None if unchanged."""
    if tokens.access_token_expires_ms - now_ms >= REFRESH_THRESHOLD_MS:
        return None
    domain = AMAZON_LOCALES[tokens.locale].domain
    resp = await _post(
        http,
        f"https://api.amazon.{domain}/auth/token",
        data={
            "app_name": "Audible",
            "app_version": APP_VERSION,
            "source_token": tokens.refresh_token,
            "requested_token_type": "access_token",
            "source_token_type": "refresh_token",
        },
    )
    if resp.status_code != 200:
        _raise_for(resp, auth_message="Amazon session expired")
    try:
        payload = resp.json()
        access_token = str(payload["access_token"])
        expires_ms = now_ms + int(payload["expires_in"]) * 1000
    except (KeyError, TypeError, ValueError) as exc:
        raise OpError("upstream_error", "Amazon returned an unexpected response", retryable=False) from exc
    return tokens.model_copy(update={"access_token": access_token, "access_token_expires_ms": expires_ms})
