"""Outbound HTTP for ops: https only, to the op's allowlisted hosts only, including every redirect hop."""

import time
from collections.abc import Callable, Mapping
from typing import Any

import httpx

MAX_REDIRECTS = 5


class DisallowedRequest(Exception):
    """The URL is not https, or its host is not in the op's allowlist."""


class HttpClient:
    def __init__(self, allowed_hosts: frozenset[str], timeout_s: float = 30.0) -> None:
        self.allowed_hosts = frozenset(host.lower() for host in allowed_hosts)
        self.timeout_s = timeout_s
        self.deadline: float | None = None
        self._clock: Callable[[], float] = time.monotonic
        # trust_env=False: no proxy, netrc or certificate settings from the environment.
        self._client = httpx.AsyncClient(timeout=timeout_s, follow_redirects=False, trust_env=False)

    def set_deadline(self, deadline: float, clock: Callable[[], float] = time.monotonic) -> None:
        """No request runs past `deadline` (on `clock`): each one's timeout shrinks to the time left, and one sent at
        or after it fails at once with `httpx.TimeoutException` (an `httpx.HTTPError`, which callers already treat as
        a failed request). A chain of retries and refreshes therefore never outlives the op's invocation."""
        self.deadline = deadline
        self._clock = clock

    def _bound(self, request: httpx.Request) -> None:
        if self.deadline is None:
            return
        left = self.deadline - self._clock()
        if left <= 0:
            raise httpx.TimeoutException("the op's deadline has passed", request=request)
        request.extensions["timeout"] = httpx.Timeout(min(self.timeout_s, left)).as_dict()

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
        self._bound(request)
        response = await self._client.send(request)
        for _ in range(MAX_REDIRECTS):
            next_request = response.next_request
            if next_request is None:
                return response
            self._check(next_request.url)
            await response.aclose()
            self._bound(next_request)
            response = await self._client.send(next_request)
        if response.next_request is not None:
            await response.aclose()
            raise httpx.TooManyRedirects("too many redirects", request=response.request)
        return response

    async def aclose(self) -> None:
        await self._client.aclose()
