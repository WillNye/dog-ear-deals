"""The read-only allowlist (tests/read_only.py) covers every registered op, and its POSTs are exactly the named
sign-in, registration, refresh, activation and GraphQL-query endpoints. `conftest.requests_are_read_only` enforces it
on every request any op sends during the suite."""

import httpx
import respx
from conftest import CURRENT_OP
from op_helpers import CHIRP_TOKENS, run_lines
from read_only import ALLOWED, NO_UPSTREAM, request_problem

from dogear_proxy.ops.registry import _REGISTRY


def registered() -> set[str]:
    return {name for (name, _) in _REGISTRY if not name.startswith("test.")}


def test_every_registered_op_is_on_the_allowlist() -> None:
    covered = {op for entry in ALLOWED for op in entry.ops}
    assert registered() - NO_UPSTREAM == covered
    assert NO_UPSTREAM <= registered()


def test_the_only_posts_are_the_named_ones() -> None:
    posts = {entry.name for entry in ALLOWED if entry.method == "POST"}
    assert posts == {
        "Amazon device registration (sign-in)",
        "Amazon device deregistration (sign-out of the proxy's own device)",
        "Amazon access-token refresh",
        "Chirp sign-in (GraphQL signIn mutation)",
        "Chirp library (GraphQL query)",
        "Chirp search (GraphQL query)",
        "Chirp wishlist (GraphQL query)",
        "Libro.fm sign-in (OAuth password grant)",
        "Kobo activation status poll",
        "Kobo device sign-in",
        "Kobo access-token refresh",
    }
    assert {entry.method for entry in ALLOWED} == {"GET", "POST"}
    mutations = {op for entry in ALLOWED for op in entry.graphql if op.startswith("mutation")}
    assert mutations == {"mutation signIn"}


def test_request_problem() -> None:
    assert request_problem("kobo.search", "GET", "https://storeapi.kobo.com/v1/products?q=x", None) is None
    # a write, an unlisted path, another op's endpoint, another host
    assert request_problem("audible.wishlist", "POST", "https://api.audible.com/1.0/wishlist", {}) is not None
    assert request_problem("kobo.wishlist", "DELETE", "https://storeapi.kobo.com/v1/user/wishlist", None) is not None
    assert request_problem("kobo.search", "GET", "https://storeapi.kobo.com/v1/library/sync", None) is not None
    assert request_problem("kindle.price", "GET", "https://api.audible.com/1.0/library", None) is not None
    # Chirp's GraphQL endpoint accepts only the op's own constant document
    search = {"query": "query AudiobookSearch($query: String!) { audiobooks { id } }"}
    assert request_problem("chirp.search", "POST", "https://api.chirpbooks.com/api/graphql", search) is None
    write = {"query": "mutation addToWishlist($id: ID!) { addToWishlist(id: $id) { id } }"}
    assert request_problem("chirp.search", "POST", "https://api.chirpbooks.com/api/graphql", write) is not None
    both = {"query": search["query"] + " mutation addToWishlist { x }"}
    assert request_problem("chirp.search", "POST", "https://api.chirpbooks.com/api/graphql", both) is not None
    assert request_problem("chirp.library", "POST", "https://api.chirpbooks.com/api/graphql", search) is not None
    # the reason names op, method and host only: never the path or query, which carry titles
    problem = request_problem("kobo.search", "GET", "https://storeapi.kobo.com/v1/secret-title?q=Secret", None)
    assert problem is not None and "secret" not in problem.lower()


@respx.mock
async def test_ops_run_with_their_name_in_context() -> None:
    """The guard attributes requests to the running op (the handler is wrapped to set `CURRENT_OP`)."""
    seen: list[str | None] = []

    def side_effect(request: httpx.Request) -> httpx.Response:
        seen.append(CURRENT_OP.get())
        return httpx.Response(200, json={"data": {"audiobooks": {"objects": []}}})

    respx.post("https://api.chirpbooks.com/api/graphql").mock(side_effect=side_effect)
    books = [{"key": "b1", "title": "Pride and Prejudice", "authors": "Jane Austen"}]
    await run_lines("chirp.search", "chirp", CHIRP_TOKENS, args={"books": books})
    assert seen == ["chirp.search"]
    assert CURRENT_OP.get() is None
