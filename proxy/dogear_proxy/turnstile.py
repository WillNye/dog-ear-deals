"""Cloudflare Turnstile server-side verification."""

import httpx

from dogear_proxy.http_client import DisallowedRequest, HttpClient

SITEVERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify"


async def verify_turnstile(
    token: str,
    *,
    secret: str,
    remote_ip: str | None,
    http: HttpClient,
    allowed_hostnames: frozenset[str],
) -> bool:
    """True only when Cloudflare reports success for a hostname we serve. Any failure is a plain False."""
    form = {"secret": secret, "response": token}
    if remote_ip:
        form["remoteip"] = remote_ip
    try:
        resp = await http.request("POST", SITEVERIFY_URL, data=form)
        resp.raise_for_status()
        body = resp.json()
        return bool(body["success"] is True and body["hostname"] in allowed_hostnames)
    except (httpx.HTTPError, DisallowedRequest, ValueError, KeyError, TypeError):
        return False
