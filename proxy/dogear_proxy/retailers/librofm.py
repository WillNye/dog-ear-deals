"""Libro.fm sign-in, library, wishlist, ISBN search and prices, ported from the source app's `librofm.py`. Upstream bodies
are never surfaced."""

import asyncio
from collections.abc import Awaitable, Callable, Mapping
from typing import Any

import httpx
from pydantic import SecretStr

from dogear_proxy.contracts import BookQuery, MatchOutcome, PriceOutcome, WishlistItem
from dogear_proxy.editions import edition_rank
from dogear_proxy.http_client import HttpClient
from dogear_proxy.matching import matches, searchable_title
from dogear_proxy.money import REGION_CURRENCY, parse_price_text, resolve_currency, to_minor
from dogear_proxy.retailers import GiveUp, LibraryPage, digits_only, isbn13
from dogear_proxy.retailers.pacing import AdaptivePacer, paced_send
from dogear_proxy.schemas import LibraryItem, LibroTokens, Locale
from dogear_proxy.stream import OpError, OutOfBudget

LIBRO_HOST = "libro.fm"
TOKEN_URL = f"https://{LIBRO_HOST}/oauth/token"
LIBRARY_URL = f"https://{LIBRO_HOST}/api/v11/library"
WISHLIST_URL = f"https://{LIBRO_HOST}/api/v11/explore/wishlist"
SEARCH_URL = f"https://{LIBRO_HOST}/api/v11/explore/search"
SEARCH_PARAMS = {"searchby": "titles", "sortby": "relevance#results"}
"""Sent with `q`. httpx percent-encodes the `#` inside the value as `%23`, as the source's aiohttp did."""
DETAILS_URL = f"https://{LIBRO_HOST}/api/v11/explore/audiobook_details"
"""Followed by `/<isbn>`; the ISBN has already matched `contracts.Isbn`."""
LIBRO_HEADERS = {
    "User-Agent": "okhttp/3.14.9",
    "X-LibroFm-Device": "sdk_phone_x86_64",
    "X-LibroFm-OsVer": "Android 11",
    "X-LibroFm-AppVer": "7.6.1",
}
_AUTH_REJECTED = frozenset({400, 401})
PRICE_ATTEMPTS = 10
PRODUCT_URL = f"https://{LIBRO_HOST}/audiobooks"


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


def _unexpected() -> OpError:
    return OpError("upstream_error", "Libro.fm returned an unexpected response", retryable=False)


def https_url(cover_url: str) -> str:
    """Libro.fm cover URLs are protocol-relative (`//covers.libro.fm/...`); prefix https (librofm.py:15)."""
    return f"https:{cover_url}" if cover_url.startswith("//") else cover_url


def _library_item(raw: Any) -> LibraryItem | None:
    if not isinstance(raw, dict) or not isinstance(raw.get("title"), str):
        return None
    authors = [a for a in raw.get("authors") or [] if isinstance(a, str)]
    cover = raw.get("cover_url")
    return LibraryItem(
        retailer="librofm",
        format="audiobook",
        title=raw["title"],
        authors=", ".join(authors),
        ebook_asin=None,
        audiobook_isbn=digits_only(raw.get("isbn")),
        image_url=https_url(cover) if isinstance(cover, str) and cover else None,
    )


async def library_page(http: HttpClient, tokens: LibroTokens, page: int) -> LibraryPage[int]:
    """`GET /api/v11/library?page=<n>` from page 1 until `total_pages`. A 401 is `auth_expired` (the source app
    deletes its saved sign-in then); any other failure is an error, never a short library."""
    try:
        resp = await http.request(
            "GET",
            LIBRARY_URL,
            headers={**LIBRO_HEADERS, "authorization": f"Bearer {tokens.access_token}"},
            params={"page": page},
        )
    except httpx.HTTPError as exc:
        raise OpError("upstream_error", "Libro.fm is unavailable", retryable=True) from exc
    status = resp.status_code
    if status in (401, 403):
        raise OpError("auth_expired", "Libro.fm session expired", upstream_status=status)
    if status != 200:
        raise OpError("upstream_error", "Libro.fm is unavailable", retryable=True, upstream_status=status)
    try:
        body = resp.json()
        total_pages = int(body["total_pages"])
        raw_items = body.get("audiobooks") or []
    except (ValueError, KeyError, TypeError, AttributeError) as exc:
        raise _unexpected() from exc
    if not isinstance(raw_items, list):
        raise _unexpected()
    items = [item for raw in raw_items if (item := _library_item(raw)) is not None]
    return LibraryPage(items=items, next=page + 1, more=page < total_pages)


def _cover(raw: Mapping[str, Any]) -> str | None:
    cover = raw.get("cover_url")
    return https_url(cover) if isinstance(cover, str) and cover else None


def _authors(raw: Mapping[str, Any]) -> list[str]:
    authors = raw.get("authors")
    return [a for a in authors if isinstance(a, str)] if isinstance(authors, list) else []


async def _authed_get(http: HttpClient, url: str, tokens: LibroTokens, params: Mapping[str, Any]) -> httpx.Response:
    """A GET with the app headers and the bearer. Network failures raise `httpx.HTTPError` to the caller."""
    headers = {**LIBRO_HEADERS, "authorization": f"Bearer {tokens.access_token}"}
    return await http.request("GET", url, headers=headers, params=params)


def _raise_if_rejected(status: int) -> None:
    if status in (401, 403):
        raise OpError("auth_expired", "Libro.fm session expired", upstream_status=status)


def _wishlist_item(raw: Any) -> WishlistItem | None:
    if not isinstance(raw, dict) or not isinstance(raw.get("title"), str):
        return None
    return WishlistItem(
        retailer="librofm",
        format="audiobook",
        title=raw["title"],
        authors=", ".join(_authors(raw)),
        ebook_asin=None,
        audiobook_isbn=digits_only(raw.get("isbn")),
        image_url=_cover(raw),
    )


async def wishlist_page(http: HttpClient, tokens: LibroTokens, page: int) -> LibraryPage[int]:
    """`GET /api/v11/explore/wishlist?page=<n>` from page 1 until `audiobook_collection.total_pages`.

    The live v11 response is `{user_info, audiobook_collection: {audiobooks, page, total_pages, ...}}`; the source
    app read `data.wishlist`, which that response never has, so its Libro.fm wishlist was always empty. A missing or
    empty collection on page 1 is an empty wishlist. On a later page it is a retryable error: the source returned
    `[]` there, dropping the pages it had already read."""
    try:
        resp = await _authed_get(http, WISHLIST_URL, tokens, {"page": page})
    except httpx.HTTPError as exc:
        raise OpError("upstream_error", "Libro.fm is unavailable", retryable=True) from exc
    status = resp.status_code
    _raise_if_rejected(status)
    if status != 200:
        raise OpError("upstream_error", "Libro.fm is unavailable", retryable=True, upstream_status=status)
    try:
        body = resp.json()
    except ValueError as exc:
        raise _unexpected() from exc
    if not isinstance(body, dict):
        raise _unexpected()
    collection = body.get("audiobook_collection")
    if not collection:
        if page == 1:
            return LibraryPage(items=[], next=page + 1, more=False)
        raise OpError("upstream_error", "Libro.fm returned an unexpected response", retryable=True)
    try:
        total_pages = int(collection["total_pages"])
        raw_items = collection.get("audiobooks") or []
    except (ValueError, KeyError, TypeError, AttributeError) as exc:
        raise _unexpected() from exc
    if not isinstance(raw_items, list):
        raise _unexpected()
    items = [item for raw in raw_items if (item := _wishlist_item(raw)) is not None]
    return LibraryPage(items=items, next=page + 1, more=page < total_pages)


def _match(query: BookQuery, status: str, reason: str) -> MatchOutcome:
    return MatchOutcome.model_validate({"key": query.key, "status": status, "reason": reason})


LIBRO_THROTTLED = "Libro.fm is throttling requests"


async def find_isbn(
    http: HttpClient, tokens: LibroTokens, query: BookQuery, pacer: AdaptivePacer, give_up: GiveUp
) -> MatchOutcome:
    """The audiobook ISBN of `query`: a title search (`q` = the normalized title, first result page only), then among
    the results whose normalized title and authors match, the English editions (`_non_english` excludes the rest),
    the preferred one (`_preferred`). Matches that are all non-English editions are `no_match`: pricing a translation
    would show a false deal. An empty normalized title is `no_match` without a request. A rejected session ends the
    op with `auth_expired`. A 429 backs off on the batch's pacer and retries (`pacing.paced_send`); once the batch
    gives up, this and every later book is `skip`/`throttled` without a request. Any other failure skips this book
    as `unavailable` (the source raised a KeyError and failed the whole sync)."""
    title = searchable_title(query.title)
    if title is None:
        return _match(query, "not_found", "no_match")
    try:
        resp = await paced_send(
            pacer,
            give_up,
            lambda: _authed_get(http, SEARCH_URL, tokens, {"q": title, **SEARCH_PARAMS}),
            LIBRO_THROTTLED,
        )
    except httpx.HTTPError:
        return _match(query, "skip", "unavailable")
    if resp is None:
        return _match(query, "skip", give_up.reason or "throttled")
    _raise_if_rejected(resp.status_code)
    if resp.status_code != 200:
        return _match(query, "skip", "unavailable")
    try:
        body = resp.json()
    except ValueError:
        return _match(query, "skip", "unavailable")
    if not isinstance(body, dict):
        return _match(query, "skip", "unavailable")
    collection = body.get("audiobook_collection")
    results = collection.get("audiobooks") if isinstance(collection, dict) else None
    if not results:
        return _match(query, "not_found", "not_found")
    if not isinstance(results, list):
        return _match(query, "skip", "unavailable")
    candidates: list[tuple[dict[str, Any], str]] = []
    for raw in results:
        if not isinstance(raw, dict) or not isinstance(raw.get("title"), str):
            continue
        isbn = digits_only(raw.get("isbn"))
        if isbn is not None and matches(query, raw["title"], _authors(raw)) and not _non_english(raw, isbn):
            candidates.append((raw, isbn))
    if not candidates:
        return _match(query, "not_found", "no_match")
    raw, isbn = _preferred(candidates)
    return MatchOutcome(key=query.key, status="found", audiobook_isbn=isbn, image_url=_cover(raw))


_ENGLISH = frozenset({"eng", "en"})
_LANGUAGE_KEYS = ("audio_language", "language")
_ENGLISH_ISBN13 = ("9780", "9781", "9798")
_ENGLISH_ISBN10 = ("0", "1")


def _languages(raw: Mapping[str, Any]) -> list[str]:
    """Language codes a search result carries, top level or under `audiobook_info` (search results recorded so far
    carry none; the details response has `audiobook_info.audio_language`)."""
    info = raw.get("audiobook_info")
    places = [raw, info] if isinstance(info, dict) else [raw]
    return [v.strip().lower() for p in places for k in _LANGUAGE_KEYS if isinstance(v := p.get(k), str)]


def _english_isbn(isbn: str) -> bool:
    """An ISBN in an English-language registration group: 978-0, 978-1 or 979-8 (ISBN-13), or group 0 or 1."""
    return isbn.startswith(_ENGLISH_ISBN13) if len(isbn) == 13 else isbn.startswith(_ENGLISH_ISBN10)


def _foreign_isbn(isbn: str) -> bool:
    """An ISBN-13 (978/979) or ISBN-10 whose registration group is not an English-language one."""
    if len(isbn) == 13 and isbn.startswith(("978", "979")) or len(isbn) == 10:
        return not _english_isbn(isbn)
    return False


def _non_english(raw: Mapping[str, Any], isbn: str) -> bool:
    """An explicit sign that a result is not an English edition: a language field that isn't English, an ISBN in a
    non-English registration group, or an edition marker in the title. Every Libro.fm region offered (us, ca, uk, au)
    is English-language."""
    languages = _languages(raw)
    if languages and not any(code in _ENGLISH for code in languages):
        return True
    return _foreign_isbn(isbn) or edition_rank(str(raw.get("title", "")), "en") is None


def _preferred(candidates: list[tuple[dict[str, Any], str]]) -> tuple[dict[str, Any], str]:
    """Among English-edition results that all match on title and authors (in relevance order), without extra
    requests: the first whose language field is English, else the first with an English-group ISBN, else the
    first."""
    for raw, isbn in candidates:
        if any(code in _ENGLISH for code in _languages(raw)):
            return raw, isbn
    for raw, isbn in candidates:
        if _english_isbn(isbn):
            return raw, isbn
    return candidates[0]


def _price_outcome(isbn: str, status: str, reason: str) -> PriceOutcome:
    return PriceOutcome.model_validate(
        {"key": isbn, "retailer": "librofm", "format": "audiobook", "status": status, "reason": reason}
    )


def _always() -> bool:
    return True


THROTTLE_DELAYS_S = (2.0, 4.0, 8.0)
"""Waits before retrying after a 429, at most 8 s each: less than the 15 s yield margin, so a wait started while
`keep_trying()` holds ends inside the op's budget."""


def _retry_after_s(resp: httpx.Response) -> float | None:
    value = resp.headers.get("retry-after", "")
    return float(value) if value.isdigit() else None


async def _details(
    http: HttpClient,
    tokens: LibroTokens,
    isbn: str,
    keep_trying: Callable[[], bool],
    sleep: Callable[[float], Awaitable[None]],
    final: bool,
) -> dict[str, Any] | PriceOutcome:
    """The details body, or the outcome when there is none.

    Like the source, up to 10 immediate attempts while the response is a non-2xx or its body is empty (or not a JSON
    object), with these exceptions: 401/403 raises `auth_expired` at once; 404 (an ISBN Libro.fm does not carry) is
    `unknown`/`not_found` without retrying; 429 waits (`THROTTLE_DELAYS_S`, or a longer Retry-After up to 8 s) and is
    `skip`/`throttled` once those waits are used up. Retries stop once `keep_trying()` is False (the op's budget is
    running low). A unit cut short that way raises `OutOfBudget`, so the batch leaves it for the continuation call,
    unless it is `final` (the call's first unit, so every call makes progress): then it is `skip`/`unavailable` (or
    `throttled`)."""
    throttles = 0
    for attempt in range(PRICE_ATTEMPTS):
        if attempt and not keep_trying():
            if not final:
                raise OutOfBudget
            break
        try:
            resp = await _authed_get(http, f"{DETAILS_URL}/{isbn13(isbn)}", tokens, {})
        except httpx.HTTPError:
            continue
        status = resp.status_code
        _raise_if_rejected(status)
        if status == 404:
            return _price_outcome(isbn, "unknown", "not_found")
        if status == 429:
            if throttles < len(THROTTLE_DELAYS_S) and not keep_trying() and not final:
                raise OutOfBudget
            if throttles == len(THROTTLE_DELAYS_S) or not keep_trying():
                return _price_outcome(isbn, "skip", "throttled")
            delay = THROTTLE_DELAYS_S[throttles]
            await sleep(min(max(delay, _retry_after_s(resp) or 0.0), THROTTLE_DELAYS_S[-1]))
            throttles += 1
            continue
        if not resp.is_success:
            continue
        try:
            body = resp.json()
        except ValueError:
            continue
        if isinstance(body, dict) and body:
            return body
    return _price_outcome(isbn, "skip", "throttled" if throttles else "unavailable")


def _price_text(data: Mapping[str, Any]) -> str | None:
    purchase = data.get("purchase_info")
    price = purchase.get("price") if isinstance(purchase, dict) else None
    if isinstance(price, str):
        return price
    if isinstance(price, int | float) and not isinstance(price, bool):
        return str(price)
    return None


async def price_isbn(
    http: HttpClient,
    tokens: LibroTokens,
    locale: Locale,
    isbn: str,
    keep_trying: Callable[[], bool] = _always,
    sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
    *,
    final: bool = True,
) -> PriceOutcome:
    """The current price of the audiobook `isbn` (already matched `contracts.Isbn`, so it is safe in the path). Libro.fm
    catalogs ISBN-13s, so an ISBN-10 (check character `X` included) is requested in its 978 form; the outcome keeps
    the key as given.

    Libro.fm gives no list price (the site fills it from Chirp). The details response has no currency field today;
    `purchase_info.currency` is honored if one appears, then a code named by the price text, then the region's
    currency. A title marked `for_sale: false` is `unavailable`, never priced. An unparseable price is `no_offer`,
    never 0. Failed requests are handled by `_details` (`final`: see there)."""
    body = await _details(http, tokens, isbn, keep_trying, sleep, final)
    if isinstance(body, PriceOutcome):
        return body
    data = body.get("data")
    purchase = data.get("purchase_info") if isinstance(data, dict) else None
    if isinstance(purchase, dict) and purchase.get("for_sale") is False:
        return _price_outcome(isbn, "skip", "unavailable")
    text = _price_text(data) if isinstance(data, dict) else None
    if not isinstance(data, dict) or not isinstance(purchase, dict) or text is None:
        return _price_outcome(isbn, "skip", "no_offer")
    try:
        amount, symbol_code = parse_price_text(text)
        currency = resolve_currency(purchase.get("currency"), symbol_code, REGION_CURRENCY[locale])
        current = to_minor(amount, currency)
    except ValueError:
        return _price_outcome(isbn, "skip", "no_offer")
    audiobook = data.get("audiobook")
    return PriceOutcome(
        key=isbn,
        retailer="librofm",
        format="audiobook",
        status="priced",
        currency=currency,
        list_price=None,
        current_price=current,
        product_url=f"{PRODUCT_URL}/{isbn13(isbn)}",
        image_url=_cover(audiobook) if isinstance(audiobook, dict) else None,
    )
