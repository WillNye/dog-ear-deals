"""Chirp sign-in, library, search and wishlist, ported from the source app's `chirp.py` (`_sign_in`, `get_library`,
`get_book`, `get_wishlist`). Upstream bodies are never surfaced."""

import asyncio
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from decimal import Decimal
from textwrap import dedent
from typing import Any

import httpx
from pydantic import SecretStr

from dogear_proxy.contracts import BookQuery, OutcomeReason, PriceOutcome, WishlistItem
from dogear_proxy.editions import edition_rank
from dogear_proxy.http_client import HttpClient
from dogear_proxy.matching import matches, searchable_title
from dogear_proxy.money import parse_price_text, resolve_currency, to_minor
from dogear_proxy.retailers import GiveUp, LibraryPage
from dogear_proxy.retailers.pacing import AdaptivePacer, paced_send
from dogear_proxy.schemas import CamelModel, ChirpTokens, LibraryItem
from dogear_proxy.stream import OpError, StreamLine, WarningLine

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


def chirp_headers(token: str | None) -> dict[str, str]:
    """The headers of every Chirp request (the recorder sends the same), with the bearer only when `token` is given."""
    headers = {"Accept": "application/json", "Content-Type": "application/json", "User-Agent": CHIRP_UA}
    if token is not None:
        headers["authorization"] = f"Bearer {token}"
    return headers


async def _account_page(
    http: HttpClient, tokens: ChirpTokens, body: dict[str, Any], entries_of: Callable[[dict[str, Any]], Any]
) -> list[Any]:
    """POST one page of an account query and return its entries (`entries_of(data)`; a missing list is empty).
    401/403 or a GraphQL auth code is `auth_expired`; any other non-200, or errors without the list, is a retryable
    `upstream_error`: a failed page fails the fetch rather than ending the list (spec §7.2)."""
    try:
        resp = await http.request("POST", CHIRP_URL, headers=chirp_headers(tokens.token), json=body)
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
    if _error_codes(errors) & AUTH_ERROR_CODES:
        raise OpError("auth_expired", _EXPIRED, upstream_status=status)
    data = payload.get("data")
    entries = entries_of(data) if isinstance(data, dict) else None
    if entries is None and errors:
        raise OpError("upstream_error", "Chirp is unavailable", retryable=True, upstream_status=status)
    if entries is None:
        entries = []
    if not isinstance(entries, list):
        raise _unexpected()
    return entries


def _error_codes(errors: object) -> set[object]:
    return {e.get("code") for e in errors if isinstance(e, dict)} if isinstance(errors, list) else set()


async def library_page(http: HttpClient, tokens: ChirpTokens, page: int) -> LibraryPage[int]:
    """One page of `currentUserAudiobooks`, 15 per page from page 1. The library ends at the first empty page. Unlike
    the source app, a failed page is an error, not the silent end of the library."""
    body = {
        "query": LIBRARY_QUERY,
        "variables": {"page": page, "pageSize": LIBRARY_PAGE_SIZE},
        "operationName": "AndroidCurrentUserAudiobooks",
    }
    entries = await _account_page(http, tokens, body, lambda data: data.get("currentUserAudiobooks"))
    items = [item for entry in entries if (item := _library_item(entry)) is not None]
    return LibraryPage(items=items, next=page + 1, more=bool(entries))


# --- search ---

CHIRP_WEB = "https://www.chirpbooks.com"
# The `AudiobookSearch` document, verbatim from the source app (chirp.py:197).
SEARCH_QUERY = (
    "fragment audiobookFields on Audiobook{id averageRating coverUrl displayAuthors displayTitle ratingsCount url a"
    "llAuthors{name slug url}} fragment audiobookWithShoppingCartAndUserAudiobookFields on Audiobook{...audiobookFi"
    "elds currentUserShoppingCartItem{id}currentUserWishlistItem{id}currentUserUserAudiobook{id}currentUserHasAutho"
    "rFollow{id}} fragment productFields on Product{discountPrice id isFreeListing listingPrice purchaseUrl savings"
    "Percent showListingPrice timeLeft bannerType} query AudiobookSearch($query:String!,$promotionFilter:String,$fi"
    "lter:String,$page:Int,$pageSize:Int){audiobooks(query:$query,promotionFilter:$promotionFilter,filter:$filter,p"
    "age:$page,pageSize:$pageSize){totalCount objects(page:$page,pageSize:$pageSize){... on Audiobook{...audiobookW"
    "ithShoppingCartAndUserAudiobookFields futureSaleDate currentProduct{...productFields}}}}}"
)
AUTH_FALLBACK_MESSAGE = "Chirp sign-in expired; searching without it."


class ChirpAuthState:
    """Shared by one `chirp.search` op: whether the site's Chirp token is still sent. The first rejection drops it
    for the rest of the op and emits one `auth_expired` warning; prices don't need a sign-in. `dropped` seeds it from
    the batch cursor, so a continuation neither sends the token again nor repeats the warning."""

    def __init__(self, emit: Callable[[StreamLine], Awaitable[None]], *, dropped: bool = False) -> None:
        self._emit = emit
        self._lock = asyncio.Lock()
        self.dropped = dropped

    async def drop(self) -> None:
        async with self._lock:
            if self.dropped:
                return
            self.dropped = True
            await self._emit(WarningLine(code="auth_expired", message=AUTH_FALLBACK_MESSAGE))


class _Rejected(Exception):
    """Chirp refused a search that carried the bearer token. `certain`: the refusal names the token (a GraphQL auth
    code or 401). A 403 is not certain: it may be a bot or region block that has nothing to do with the sign-in."""

    def __init__(self, *, certain: bool) -> None:
        super().__init__()
        self.certain = certain


class _Unavailable(Exception):
    """The search failed for this book (network, non-200, not JSON, unexpected shape)."""


class _GaveUp(Exception):
    """Chirp kept throttling and the batch gave up (`pacing.paced_send`)."""


CHIRP_THROTTLED = "Chirp is throttling requests"


@dataclass(frozen=True)
class SearchPacing:
    """The batch's shared pacer and give-up, for every search request of `chirp.search`."""

    pacer: AdaptivePacer
    give_up: GiveUp


async def _search(http: HttpClient, title: str, token: str | None, pacing: SearchPacing) -> list[Any]:
    """The `objects` of one `AudiobookSearch` for `title`, sent on the batch's pacer (a 429 backs off and retries).
    Raises `_Rejected` when a search that sent a token is refused (a GraphQL auth code or 401/403), `_GaveUp` once the
    batch has given up on throttling, `_Unavailable` on any other failure."""
    body = {
        "query": SEARCH_QUERY,
        "variables": {"query": title, "filter": "all", "page": 1, "promotionFilter": "default"},
        "operationName": "AudiobookSearch",
    }
    try:
        resp = await paced_send(
            pacing.pacer,
            pacing.give_up,
            lambda: http.request("POST", CHIRP_URL, headers=chirp_headers(token), json=body),
            CHIRP_THROTTLED,
        )
    except httpx.HTTPError as exc:
        raise _Unavailable from exc
    if resp is None:
        raise _GaveUp
    if token is not None and resp.status_code in (401, 403):
        raise _Rejected(certain=resp.status_code == 401)
    if resp.status_code != 200:
        raise _Unavailable
    try:
        payload = resp.json()
    except ValueError as exc:
        raise _Unavailable from exc
    if not isinstance(payload, dict):
        raise _Unavailable
    if token is not None and _error_codes(payload.get("errors")) & AUTH_ERROR_CODES:
        raise _Rejected(certain=True)
    data = payload.get("data")
    audiobooks = data.get("audiobooks") if isinstance(data, dict) else None
    objects = audiobooks.get("objects") if isinstance(audiobooks, dict) else None
    if not isinstance(objects, list):
        raise _Unavailable
    return objects


def _price(text: object) -> tuple[Decimal, str | None] | None:
    if not isinstance(text, str):
        return None
    try:
        return parse_price_text(text)
    except ValueError:
        return None


def _priced(query: BookQuery, book: dict[str, Any], product: dict[str, Any]) -> PriceOutcome | None:
    """The outcome for a matched book, or None when its prices can't be read (never a made-up $0)."""
    listing = _price(product.get("listingPrice"))
    free = product.get("isFreeListing") is True
    discount = None if free else _price(product.get("discountPrice"))
    if not free and (listing is None or discount is None):
        return None
    symbols = {p[1] for p in (listing, discount) if p is not None and p[1] is not None}
    if len(symbols) > 1:  # two currencies for one product: don't guess
        return None
    currency = resolve_currency(None, next(iter(symbols), None), "USD")
    try:
        current = 0 if discount is None else to_minor(discount[0], currency)
        list_price = None if listing is None else to_minor(listing[0], currency)
    except ValueError:
        return None
    url = book.get("url")
    if isinstance(url, str) and url.startswith(("https://", "http://")):
        product_url: str | None = url
    elif isinstance(url, str) and url.startswith("/"):
        product_url = f"{CHIRP_WEB}{url}"
    else:  # the source prefixes any other url too, which would build `https://www.chirpbooks.comfoo`: no link
        product_url = None
    cover = book.get("coverUrl")
    return PriceOutcome(
        key=query.key,
        retailer="chirp",
        format="audiobook",
        status="priced",
        currency=currency,
        list_price=list_price,
        current_price=current,
        product_url=product_url,
        image_url=cover if isinstance(cover, str) and cover else None,
    )


def _not_priced(query: BookQuery, status: str, reason: OutcomeReason) -> PriceOutcome:
    return PriceOutcome.model_validate(
        {"key": query.key, "retailer": "chirp", "format": "audiobook", "status": status, "reason": reason}
    )


def _authors(book: dict[str, Any]) -> list[str]:
    authors = book.get("allAuthors")
    if not isinstance(authors, list):
        return []
    return [a["name"] for a in authors if isinstance(a, dict) and isinstance(a.get("name"), str)]


async def search_book(
    http: HttpClient, tokens: ChirpTokens | None, query: BookQuery, auth: ChirpAuthState, pacing: SearchPacing
) -> PriceOutcome:
    """Search Chirp for one book and price the first priceable match (spec §10 #8: the normalized `displayTitle`
    is compared). Chirp sends no language field, so a translated edition is told by its title's marker ("(Spanish
    Edition)") and never taken; unmarked editions come before ones marked English (`editions.edition_rank` for `en`:
    Chirp is a US, English-language store). Only translated matches is `unknown`/`no_match`.

    The bearer is sent only while `auth` holds it. A refused search is retried anonymously; the token is dropped for
    the rest of the op when the refusal names it (a GraphQL auth code or 401), or after a 403 only when the anonymous
    retry succeeds (else the 403 was not about the sign-in, which is kept). A 429 backs off on the batch's pacer; once
    the batch gives up, this and every later book is `skip`/`throttled` without a request."""
    title = searchable_title(query.title)
    if title is None:
        return _not_priced(query, "unknown", "no_match")
    token = tokens.token if tokens is not None and not auth.dropped else None
    try:
        try:
            objects = await _search(http, title, token, pacing)
        except _Rejected as rejected:
            if rejected.certain:
                await auth.drop()
            objects = await _search(http, title, None, pacing)
            if not rejected.certain:
                await auth.drop()
    except _GaveUp:
        return _not_priced(query, "skip", pacing.give_up.reason or "throttled")
    except (_Unavailable, _Rejected):
        return _not_priced(query, "skip", "unavailable")
    if not objects:
        return _not_priced(query, "unknown", "not_found")
    ranked: list[tuple[int, dict[str, Any], dict[str, Any]]] = []
    for book in objects:
        if not isinstance(book, dict) or not isinstance(product := book.get("currentProduct"), dict):
            continue
        display_title = book.get("displayTitle")
        if not isinstance(display_title, str) or not matches(query, display_title, _authors(book)):
            continue
        rank = edition_rank(display_title, "en")
        if rank is not None:  # a translated edition is never priced: a cheaper one would show as a false deal
            ranked.append((rank, book, product))
    for _, book, product in sorted(ranked, key=lambda entry: entry[0]):  # stable: Chirp's order within a rank
        if (outcome := _priced(query, book, product)) is not None:
            return outcome
    return _not_priced(query, "skip", "no_offer") if ranked else _not_priced(query, "unknown", "no_match")


# --- wishlist ---

WISHLIST_PAGE_SIZE = 15
# The `FetchWishlistDealAudiobooks` document, verbatim from the source app (chirp.py:245). It lists only wishlisted
# books currently on sale. Probe of 2026-12-11 for a full-wishlist query: dropping `filter` is rejected by Chirp
# (the argument is required), and `filter:"all"` is rejected as invalid, with or without `salability`. No
# full-wishlist query was found, so the source query stays and `WISHLIST_ONLY_ON_SALE` tells the site the list is
# partial (spec §7.2).
WISHLIST_QUERY = (
    "fragment audiobookFields on Audiobook{id averageRating coverUrl displayAuthors displayTitle ratingsCount url a"
    "llAuthors{name slug url}} fragment productFields on Product{discountPrice id isFreeListing listingPrice purcha"
    "seUrl savingsPercent showListingPrice timeLeft bannerType} query FetchWishlistDealAudiobooks($page:Int,$pageSi"
    'ze:Int){currentUserWishlist{paginatedItems(filter:"currently_promoted",sort:"promotion_end_date",salability:cu'
    "rrent_or_future){totalCount objects(page:$page,pageSize:$pageSize){... on WishlistItem{id audiobook{...audiobo"
    "okFields currentProduct{...productFields}}}}}}}"
)
WISHLIST_ONLY_ON_SALE = True


def _wishlist_item(entry: Any) -> WishlistItem | None:
    audiobook = entry.get("audiobook") if isinstance(entry, dict) else None
    if not isinstance(audiobook, dict) or not isinstance(audiobook.get("displayTitle"), str):
        return None
    cover = audiobook.get("coverUrl")
    return WishlistItem(
        retailer="chirp",
        format="audiobook",
        title=audiobook["displayTitle"],
        authors=", ".join(_authors(audiobook)),
        ebook_asin=None,
        audiobook_isbn=None,
        image_url=cover if isinstance(cover, str) and cover else None,
    )


def _wishlist_objects(data: dict[str, Any]) -> Any:
    wishlist = data.get("currentUserWishlist")
    paginated = wishlist.get("paginatedItems") if isinstance(wishlist, dict) else None
    return paginated.get("objects") if isinstance(paginated, dict) else None


async def wishlist_page(http: HttpClient, tokens: ChirpTokens, page: int) -> LibraryPage[int]:
    """One page of the wishlist, 15 per page from page 1, ending at the first empty page. A failed page fails the
    fetch (spec §7.2)."""
    body = {
        "query": WISHLIST_QUERY,
        "variables": {"page": page, "pageSize": WISHLIST_PAGE_SIZE},
        "operationName": "FetchWishlistDealAudiobooks",
    }
    entries = await _account_page(http, tokens, body, _wishlist_objects)
    items: list[CamelModel] = [item for entry in entries if (item := _wishlist_item(entry)) is not None]
    return LibraryPage(items=items, next=page + 1, more=bool(entries))
