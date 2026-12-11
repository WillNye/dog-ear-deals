"""Chirp sign-in and library, ported from the source app's `chirp.py` (`_sign_in`, `get_library`). Upstream bodies
are never surfaced."""

from textwrap import dedent
from typing import Any

import httpx
from pydantic import SecretStr

from dogear_proxy.http_client import HttpClient
from dogear_proxy.retailers import LibraryPage
from dogear_proxy.schemas import ChirpTokens, LibraryItem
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


LIBRARY_PAGE_SIZE = 15
LIBRARY_QUERY = dedent("""
    query AndroidCurrentUserAudiobooks($page: Int!, $pageSize: Int!) {
        currentUserAudiobooks(page: $page, pageSize: $pageSize, sort: TITLE_A_Z, clientCapabilities: [CHIRP_AUDIO]) {
            audiobook {
                id
                coverUrl
                allAuthors{name}
                displayTitle
                displayAuthors
                displayNarrators
                durationMs
                description
                publisher
            }
            archived
            playable
            finishedAt
            currentOverallOffsetMs
        }
    }
""")
_EXPIRED = "Chirp session expired"


def _unexpected() -> OpError:
    return OpError("upstream_error", "Chirp returned an unexpected response", retryable=False)


def _library_item(entry: Any) -> LibraryItem | None:
    audiobook = entry.get("audiobook") if isinstance(entry, dict) else None
    if not isinstance(audiobook, dict) or not isinstance(audiobook.get("displayTitle"), str):
        return None
    authors = [
        a["name"] for a in audiobook.get("allAuthors") or [] if isinstance(a, dict) and isinstance(a.get("name"), str)
    ]
    cover = audiobook.get("coverUrl")
    return LibraryItem(
        retailer="chirp",
        format="audiobook",
        title=audiobook["displayTitle"],
        authors=", ".join(authors),
        ebook_asin=None,
        audiobook_isbn=None,
        image_url=cover if isinstance(cover, str) and cover else None,
    )


async def library_page(http: HttpClient, tokens: ChirpTokens, page: int) -> LibraryPage[int]:
    """One page of `currentUserAudiobooks`, 15 per page from page 1. The library ends at the first empty page. Unlike
    the source app, a failed page is an error, not the silent end of the library."""
    try:
        resp = await http.request(
            "POST",
            CHIRP_URL,
            headers={
                "Accept": "application/json",
                "Content-Type": "application/json",
                "User-Agent": CHIRP_UA,
                "authorization": f"Bearer {tokens.token}",
            },
            json={
                "query": LIBRARY_QUERY,
                "variables": {"page": page, "pageSize": LIBRARY_PAGE_SIZE},
                "operationName": "AndroidCurrentUserAudiobooks",
            },
        )
    except httpx.HTTPError as exc:
        raise _unavailable() from exc
    status = resp.status_code
    if status in (401, 403):
        raise OpError("auth_expired", _EXPIRED, upstream_status=status)
    if status != 200:
        raise OpError("upstream_error", "Chirp is unavailable", retryable=True, upstream_status=status)
    try:
        payload = resp.json()
    except ValueError as exc:
        raise _unexpected() from exc
    if not isinstance(payload, dict):
        raise _unexpected()
    errors = payload.get("errors") or []
    if {e.get("code") for e in errors if isinstance(e, dict)} & AUTH_ERROR_CODES:
        raise OpError("auth_expired", _EXPIRED, upstream_status=status)
    data = payload.get("data")
    entries = data.get("currentUserAudiobooks") if isinstance(data, dict) else None
    if entries is None and errors:
        raise OpError("upstream_error", "Chirp is unavailable", retryable=True, upstream_status=status)
    if entries is None:
        entries = []
    if not isinstance(entries, list):
        raise _unexpected()
    items = [item for entry in entries if (item := _library_item(entry)) is not None]
    return LibraryPage(items=items, next=page + 1, more=bool(entries))
