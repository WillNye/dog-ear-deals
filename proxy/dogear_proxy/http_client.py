"""Outbound HTTP for ops: https only, to the op's allowlisted hosts only, including every redirect hop."""

from collections.abc import Mapping
from typing import Any

import httpx

MAX_REDIRECTS = 5


class DisallowedRequest(Exception):
    """The URL is not https, or its host is not in the op's allowlist."""


class HttpClient:
    def __init__(self, allowed_hosts: frozenset[str], timeout_s: float = 30.0) -> None:
        self.allowed_hosts = frozenset(host.lower() for host in allowed_hosts)
        # trust_env=False: no proxy, netrc or certificate settings from the environment.
        self._client = httpx.AsyncClient(timeout=timeout_s, follow_redirects=False, trust_env=False)

    def _check(self, url: httpx.URL) -> None:
        # Messages name the scheme and host only, never the path or query string.
        if url.scheme != "https":
            raise DisallowedRequest(f"scheme not allowed: {url.scheme}")
        if url.host not in self.allowed_hosts or url.port not in (None, 443) or url.userinfo:
            raise DisallowedRequest(f"host not allowed: {url.host}")

    async def request(
        self,
        method: str,
        url: str,
        *,
        headers: Mapping[str, str] | None = None,
        params: Mapping[str, Any] | None = None,
        json: Any = None,
        data: Mapping[str, Any] | None = None,
        content: bytes | str | None = None,
    ) -> httpx.Response:
        """Send a request. Redirects are followed by hand, at most 5, and each hop is checked first."""
        request = self._client.build_request(
            method, url, headers=headers, params=params, json=json, data=data, content=content
        )
        self._check(request.url)
        response = await self._client.send(request)
        for _ in range(MAX_REDIRECTS):
            next_request = response.next_request
            if next_request is None:
                return response
            self._check(next_request.url)
            await response.aclose()
            response = await self._client.send(next_request)
        if response.next_request is not None:
            await response.aclose()
            raise httpx.TooManyRedirects("too many redirects", request=response.request)
        return response

    async def aclose(self) -> None:
        await self._client.aclose()
