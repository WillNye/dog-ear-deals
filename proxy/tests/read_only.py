"""The read-only allowlist: every upstream request a registered op may send, by method, host and path, each entry named.

Ops never write to a retailer account: no purchase, wishlist edit or follow. Every retailer read is a GET. The only
POSTs are named below, each for a reason: signing in, registering or deregistering the proxy's own device, refreshing a
token, polling Kobo's activation, and Chirp's GraphQL, whose documents are constants (queries, plus the `signIn`
mutation for `chirp.signIn` only) with titles only in `variables`.

`conftest.requests_are_read_only` checks every request any op sends during the suite against this table, and
`test_read_only.py` checks the table covers every registered op. Import as `from read_only import ...`."""

import re
from dataclasses import dataclass, field
from typing import Any

import httpx

AMAZON_DOMAIN = r"(?:com|ca|co\.uk|com\.au|in|fr|de|it|es|co\.jp)"  # retailers/amazon/locales.py
AMAZON_OPS = frozenset({"audible.library", "audible.wishlist", "audible.search"}) | frozenset(
    {"kindle.library", "kindle.findAsins", "kindle.price"}
)
KOBO_STORE_OPS = frozenset({"kobo.library", "kobo.wishlist", "kobo.search"})
NO_UPSTREAM = frozenset({"system.ping"})
"""Registered ops that send no upstream request at all."""


@dataclass(frozen=True)
class Allowed:
    name: str
    method: str
    host: str
    path: str
    ops: frozenset[str]
    graphql: frozenset[str] = field(default_factory=frozenset)
    """For a GraphQL POST: the operations its document may define (a mutation only if named here)."""

    def matches(self, method: str, url: httpx.URL) -> bool:
        return (
            method == self.method
            and re.fullmatch(self.host, url.host) is not None
            and re.fullmatch(self.path, url.path) is not None
        )


ALLOWED: tuple[Allowed, ...] = (
    # --- Amazon (Audible and Kindle share the session) ---
    Allowed("Amazon device registration (sign-in)", "POST", rf"api\.amazon\.{AMAZON_DOMAIN}", "/auth/register",
            frozenset({"amazon.register"})),
    Allowed("Amazon device deregistration (sign-out of the proxy's own device)", "POST",
            rf"api\.amazon\.{AMAZON_DOMAIN}", "/auth/deregister", frozenset({"amazon.deregister"})),
    Allowed("Amazon access-token refresh", "POST", rf"api\.amazon\.{AMAZON_DOMAIN}", "/auth/token",
            AMAZON_OPS | {"amazon.deregister"}),
    Allowed("Audible library", "GET", rf"api\.audible\.{AMAZON_DOMAIN}", "/1.0/library",
            frozenset({"audible.library"})),
    Allowed("Audible wishlist", "GET", rf"api\.audible\.{AMAZON_DOMAIN}", "/1.0/wishlist",
            frozenset({"audible.wishlist"})),
    Allowed("Audible catalog search", "GET", rf"api\.audible\.{AMAZON_DOMAIN}", "/1.0/catalog/products",
            frozenset({"audible.search"})),
    Allowed("Kindle library", "GET", rf"read\.amazon\.{AMAZON_DOMAIN}", "/kindle-library/search",
            frozenset({"kindle.library"})),
    Allowed("Kindle store search (KWS)", "GET", rf"www\.amazon\.{AMAZON_DOMAIN}", "/kindle-dbs/kws",
            frozenset({"kindle.findAsins"})),
    Allowed("Kindle offers", "GET", rf"www\.amazon\.{AMAZON_DOMAIN}", r"/api/bifrost/offers/batch/v1/[A-Z0-9,]+",
            frozenset({"kindle.price"})),
    # --- Chirp (GraphQL: every call is a POST) ---
    Allowed("Chirp sign-in (GraphQL signIn mutation)", "POST", r"api\.chirpbooks\.com", "/api/graphql",
            frozenset({"chirp.signIn"}), graphql=frozenset({"mutation signIn"})),
    Allowed("Chirp library (GraphQL query)", "POST", r"api\.chirpbooks\.com", "/api/graphql",
            frozenset({"chirp.library"}), graphql=frozenset({"query AndroidCurrentUserAudiobooks"})),
    Allowed("Chirp search (GraphQL query)", "POST", r"api\.chirpbooks\.com", "/api/graphql",
            frozenset({"chirp.search"}), graphql=frozenset({"query AudiobookSearch"})),
    Allowed("Chirp wishlist (GraphQL query)", "POST", r"api\.chirpbooks\.com", "/api/graphql",
            frozenset({"chirp.wishlist"}), graphql=frozenset({"query FetchWishlistDealAudiobooks"})),
    # --- Libro.fm ---
    Allowed("Libro.fm sign-in (OAuth password grant)", "POST", r"libro\.fm", "/oauth/token",
            frozenset({"librofm.signIn"})),
    Allowed("Libro.fm library", "GET", r"libro\.fm", "/api/v11/library", frozenset({"librofm.library"})),
    Allowed("Libro.fm wishlist", "GET", r"libro\.fm", "/api/v11/explore/wishlist", frozenset({"librofm.wishlist"})),
    Allowed("Libro.fm search", "GET", r"libro\.fm", "/api/v11/explore/search", frozenset({"librofm.findIsbns"})),
    Allowed("Libro.fm audiobook details", "GET", r"libro\.fm", r"/api/v11/explore/audiobook_details/\d{13}",
            frozenset({"librofm.price"})),
    # --- Kobo ---
    Allowed("Kobo activation page", "GET", r"auth\.kobobooks\.com", "/ActivateOnWeb",
            frozenset({"kobo.activateStart"})),
    Allowed("Kobo activation status poll", "POST", r"auth\.kobobooks\.com",
            r"/ActivateOnWeb/CheckStatus|(?ai:/[a-z]{2}/[a-z]{2}(-[a-z]{2})?/activateonweb/poll)",
            frozenset({"kobo.activatePoll"})),
    Allowed("Kobo device sign-in", "POST", r"storeapi\.kobo\.com", "/v1/auth/device", frozenset({"kobo.activatePoll"})),
    Allowed("Kobo access-token refresh", "POST", r"storeapi\.kobo\.com", "/v1/auth/refresh", KOBO_STORE_OPS),
    Allowed("Kobo library sync", "GET", r"storeapi\.kobo\.com", "/v1/library/sync", frozenset({"kobo.library"})),
    Allowed("Kobo wishlist", "GET", r"storeapi\.kobo\.com", "/v1/user/wishlist", frozenset({"kobo.wishlist"})),
    Allowed("Kobo product search", "GET", r"storeapi\.kobo\.com", "/v1/products", frozenset({"kobo.search"})),
)  # fmt: skip

_GRAPHQL_DEFINITION = re.compile(r"\b(query|mutation|subscription)\s+(\w+)")


def graphql_operations(body: Any) -> frozenset[str]:
    """`"<kind> <name>"` of every operation the request's GraphQL document defines (fragments aside)."""
    query = body.get("query") if isinstance(body, dict) else None
    if not isinstance(query, str):
        return frozenset({"<no document>"})
    return frozenset(f"{kind} {name}" for kind, name in _GRAPHQL_DEFINITION.findall(query))


def request_problem(op: str, method: str, url: str, json_body: Any) -> str | None:
    """Why `op` may not send this request, or None when an allowlist entry covers it. The reason names the op, the
    method and the host only (never the path or query, which carry titles)."""
    parsed = httpx.URL(url)
    for entry in ALLOWED:
        if op not in entry.ops or not entry.matches(method.upper(), parsed):
            continue
        if entry.graphql and not graphql_operations(json_body) <= entry.graphql:
            return f"{op}: {method} {parsed.host} sends a GraphQL operation outside {sorted(entry.graphql)}"
        return None
    return f"{op}: {method} {parsed.host} is not on the read-only allowlist"
