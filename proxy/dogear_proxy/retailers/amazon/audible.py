"""Audible requests (retailers inventory §3.5): the library, the wishlist and catalog search."""

import math
import re
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any, Literal

import httpx

from dogear_proxy.contracts import BookQuery, OutcomeReason, PriceOutcome, WishlistItem
from dogear_proxy.editions import STORE_LANGUAGE, edition_rank_with_language
from dogear_proxy.matching import normalized_title, searchable_title
from dogear_proxy.money import REGION_CURRENCY, resolve_currency, to_minor
from dogear_proxy.retailers import GiveUp, LibraryPage, digits_only
from dogear_proxy.retailers.amazon.session import (
    AMAZON_THROTTLING,
    REJECTED,
    THROTTLED,
    AmazonSession,
    audible_host,
    json_list,
    json_object,
    raise_unless_ok,
)
from dogear_proxy.retailers.pacing import PACE_ATTEMPTS, AdaptivePacer
from dogear_proxy.schemas import LibraryItem, Locale
from dogear_proxy.stream import OpError

AUDIBLE_PAGE_SIZE = 1000
AUDIBLE_RESPONSE_GROUPS = "contributors, media, product_attrs, product_desc, product_extended_attrs"
AUDIBLE_WISHLIST_PAGE_SIZE = 50
AUDIBLE_WISHLIST_RESPONSE_GROUPS = "contributors, product_attrs, product_desc, product_extended_attrs"
AUDIBLE_SEARCH_PAGE_SIZE = 50
AUDIBLE_SEARCH_RESPONSE_GROUPS = (
    "contributors, media, price, product_attrs, product_desc, product_extended_attrs, product_plan_details, "
    "product_plans"
)


def _authors(raw: dict[str, Any]) -> str:
    names = [a["name"] for a in raw.get("authors") or [] if isinstance(a, dict) and isinstance(a.get("name"), str)]
    return ", ".join(names)


def _image_500(raw: dict[str, Any]) -> str | None:
    images = raw.get("product_images")
    image = images.get("500") if isinstance(images, dict) else None
    return image if isinstance(image, str) else None


_EPOCH = datetime(1970, 1, 1, tzinfo=UTC)


@dataclass(frozen=True)
class AudibleLibraryPage(LibraryPage[int]):
    """A library page plus the newest `purchase_date` on it (epoch ms), for the next incremental read's `since`."""

    newest_purchase_ms: int | None = None


def purchase_ms(raw: Any) -> int | None:
    """An item's `purchase_date` (ISO 8601, such as `2025-12-01T10:00:00.123Z`) as epoch ms; None if absent or
    unparseable."""
    value = raw.get("purchase_date") if isinstance(raw, dict) else None
    if not isinstance(value, str):
        return None
    try:
        moment = datetime.fromisoformat(value)
    except ValueError:
        return None
    if moment.tzinfo is None:
        moment = moment.replace(tzinfo=UTC)
    return (moment - _EPOCH) // timedelta(milliseconds=1)


def _audible_item(raw: Any) -> LibraryItem | None:
    """A library entry as owned, whatever its origin: like the source, an Audible Plus title added to the library
    counts."""
    if not isinstance(raw, dict) or not isinstance(raw.get("title"), str):
        return None
    return LibraryItem(
        retailer="audible",
        format="audiobook",
        title=raw["title"],
        authors=_authors(raw),
        ebook_asin=None,
        audiobook_isbn=digits_only(raw.get("isbn")),
        image_url=_image_500(raw),
    )


def _wishlist_item(raw: Any) -> WishlistItem | None:
    if not isinstance(raw, dict) or not isinstance(raw.get("title"), str):
        return None
    return WishlistItem(
        retailer="audible",
        format="audiobook",
        title=raw["title"],
        authors=_authors(raw),
        ebook_asin=None,
        audiobook_isbn=digits_only(raw.get("isbn")),
        image_url=_image_500(raw),
    )


def _count(value: object) -> int | None:
    if isinstance(value, bool):
        return None
    try:
        count = int(value)  # type: ignore[call-overload]
    except (TypeError, ValueError):
        return None
    return count if count >= 0 else None


def _total_count(resp: httpx.Response) -> int | None:
    return _count(resp.headers.get("total-count"))


async def _signed_json(
    session: AmazonSession, pacer: AdaptivePacer, url: str, params: dict[str, Any]
) -> tuple[httpx.Response, dict[str, Any]]:
    """One signed GET on `pacer`'s slots, with the session's single refresh on a 401/403. A 429/503 slows the pacer
    and retries, up to `PACE_ATTEMPTS` sends; then a retryable `upstream_error` (a read can't skip a page, and a
    partial library would surface owned books as deals). Any other non-200 is a retryable `upstream_error`, a body
    that is not a JSON object an `upstream_error`. A paced wait past the deadline raises `stream.OutOfBudget`."""
    throttled = 0
    while True:
        await pacer.wait_for_slot()
        generation = session.generation
        resp = await session.signed_get(url, params, {})
        if resp.status_code in THROTTLED:
            pacer.throttled()
            throttled += 1
            if throttled >= PACE_ATTEMPTS:
                raise OpError("upstream_error", AMAZON_THROTTLING, retryable=True, upstream_status=resp.status_code)
            continue
        if resp.status_code not in REJECTED:
            break
        await session.refresh_after_rejection(resp.status_code, generation)
    raise_unless_ok(resp)
    pacer.succeeded()
    return resp, json_object(resp)


async def audible_library_page(
    session: AmazonSession, pacer: AdaptivePacer, page: int, purchased_after: str | None = None
) -> AudibleLibraryPage:
    """`GET /1.0/library`, 1000 per page from page 1. The page count comes from the `total-count` response header
    (the source app read a `total_results` body field that Audible doesn't send, so it stopped after page 1); without
    the header, a full page means there may be another. `purchased_after` (UTC ISO 8601 with milliseconds) limits the
    read to later purchases."""
    url = f"https://{audible_host(session.domain)}/1.0/library"
    params: dict[str, Any] = {
        "num_results": AUDIBLE_PAGE_SIZE,
        "page": page,
        "response_groups": AUDIBLE_RESPONSE_GROUPS,
    }
    if purchased_after is not None:
        params["purchased_after"] = purchased_after
    resp, body = await _signed_json(session, pacer, url, params)
    raw_items = json_list(body, "items")
    total = _total_count(resp)
    more = page < math.ceil(total / AUDIBLE_PAGE_SIZE) if total is not None else len(raw_items) == AUDIBLE_PAGE_SIZE
    items = [item for raw in raw_items if (item := _audible_item(raw)) is not None]
    purchases = [ms for raw in raw_items if (ms := purchase_ms(raw)) is not None]
    return AudibleLibraryPage(
        items=items, next=page + 1, more=more, total=total, newest_purchase_ms=max(purchases, default=None)
    )


async def audible_wishlist_page(session: AmazonSession, pacer: AdaptivePacer, page: int) -> LibraryPage[int]:
    """`GET /1.0/wishlist`, 50 per page from page 0 (source audible.py:73). The total comes from the `total-count`
    header, else the body's `total_results` (which the wishlist does send); without either, a full page means there
    may be another."""
    url = f"https://{audible_host(session.domain)}/1.0/wishlist"
    params = {
        "num_results": AUDIBLE_WISHLIST_PAGE_SIZE,
        "page": page,
        "response_groups": AUDIBLE_WISHLIST_RESPONSE_GROUPS,
    }
    resp, body = await _signed_json(session, pacer, url, params)
    raw_items = json_list(body, "products")
    total = _total_count(resp)
    if total is None:
        total = _count(body.get("total_results"))
    if total is not None:
        more = page + 1 < math.ceil(total / AUDIBLE_WISHLIST_PAGE_SIZE)
    else:
        more = len(raw_items) == AUDIBLE_WISHLIST_PAGE_SIZE
    items = [item for raw in raw_items if (item := _wishlist_item(raw)) is not None]
    return LibraryPage(items=items, next=page + 1, more=more, total=total)


AUDIBLE_THROTTLED = "Audible is throttling requests; skipping the remaining Audible lookups."
NO_WHISPERSYNC_LOCALES: frozenset[Locale] = frozenset({"ca"})  # spec §10 #7: no ws4v upsell in Canada
_ASIN = re.compile(r"^[A-Z0-9]{10}$")


_Status = Literal["priced", "unknown", "skip"]


def _outcome(query: BookQuery, status: _Status, reason: OutcomeReason | None = None, **fields: Any) -> PriceOutcome:
    return PriceOutcome(key=query.key, retailer="audible", format="audiobook", status=status, reason=reason, **fields)


def _base(price: object, kind: str) -> object:
    entry = price.get(kind) if isinstance(price, dict) else None
    return entry.get("base") if isinstance(entry, dict) else None


def _minor(amount: object, currency: str) -> int | None:
    """A JSON number as minor units, or None when it is missing or unusable (a string, bool, negative, NaN, ...)."""
    if isinstance(amount, bool) or not isinstance(amount, int | float):
        return None
    try:
        return to_minor(amount, currency)
    except ValueError:
        return None


def _priced(query: BookQuery, product: dict[str, Any], locale: Locale, domain: str) -> PriceOutcome | None:
    """The outcome for a title-matched product, or None when it lacks a usable lowest or list price."""
    price = product.get("price")
    list_entry = price.get("list_price") if isinstance(price, dict) else None
    code = list_entry.get("currency_code") if isinstance(list_entry, dict) else None
    currency = resolve_currency(code, None, REGION_CURRENCY[locale])
    current = _minor(_base(price, "lowest_price"), currency)
    list_price = _minor(_base(price, "list_price"), currency)
    if current is None or list_price is None:
        return None
    alt = None if locale in NO_WHISPERSYNC_LOCALES else _minor(_base(price, "ws4v_upsell_price"), currency)
    plans = product.get("plans")
    plus = any(
        isinstance(plan, dict) and isinstance(plan.get("plan_name"), str) and "Minerva" in plan["plan_name"]
        for plan in (plans if isinstance(plans, list) else [])
    )
    asin = product.get("asin")
    return _outcome(
        query,
        "priced",
        currency=currency,
        list_price=list_price,
        current_price=current,
        alt_price=alt,
        plus_catalog=plus,
        product_url=f"https://www.audible.{domain}/pd/{asin}" if isinstance(asin, str) and _ASIN.match(asin) else None,
        image_url=_image_500(product),
    )


async def search_book(
    session: AmazonSession, pacer: AdaptivePacer, give_up: GiveUp, locale: Locale, query: BookQuery
) -> PriceOutcome:
    """Price one book from Audible's catalog (source audible.py:20): search by normalized title and raw authors, then
    take the first product whose normalized title equals the query's and that has a lowest and a list price. There is
    no author check: the API's `author` filter does that. Unlike the source, a translated edition is never taken (its
    `language` names neither the store's language nor English, or its title carries such a marker); editions in the
    store's language come first, then English ones, each in Audible's order. Title matches that all lack usable prices
    are `skip`/`no_offer`; no title match (or only translated ones) is `unknown`/`no_match`.

    Every request waits for a paced slot. A 429/503 slows the pacer and retries, up to `PACE_ATTEMPTS`; then the
    batch gives up (one warning) and this and every later book is `skip`/`throttled` without a request. A 401/403
    refreshes the session once and retries; a rejection after that ends the op (`auth_expired`). Any other failure is
    `skip`/`unavailable` for this book only. Raises `stream.OutOfBudget` when the next slot lies past the budget."""
    if give_up.reason is not None:
        return _outcome(query, "skip", give_up.reason)
    title = searchable_title(query.title)
    if title is None:
        return _outcome(query, "unknown", "no_match")
    url = f"https://{audible_host(session.domain)}/1.0/catalog/products"
    params = {
        "num_results": AUDIBLE_SEARCH_PAGE_SIZE,
        "author": query.authors,
        "title": title,
        "response_groups": AUDIBLE_SEARCH_RESPONSE_GROUPS,
    }
    throttled = 0
    while True:
        await pacer.wait_for_slot()
        if give_up.reason is not None:  # tripped by another book while this one waited
            return _outcome(query, "skip", give_up.reason)
        generation = session.generation
        try:
            resp = await session.signed_get(url, params, {})
        except OpError:  # a network error
            return _outcome(query, "skip", "unavailable")
        if resp.status_code in THROTTLED:
            pacer.throttled()
            throttled += 1
            if throttled >= PACE_ATTEMPTS:
                await give_up.trip("throttled", "throttled", AUDIBLE_THROTTLED)
                return _outcome(query, "skip", "throttled")
            continue
        if resp.status_code in REJECTED:
            await session.refresh_after_rejection(resp.status_code, generation)
            continue
        break
    if resp.status_code != 200:
        return _outcome(query, "skip", "unavailable")
    pacer.succeeded()
    try:
        body = resp.json()
    except ValueError:
        return _outcome(query, "skip", "unavailable")
    products = body.get("products", []) if isinstance(body, dict) else None
    if not isinstance(products, list):
        return _outcome(query, "skip", "unavailable")
    if not products:
        return _outcome(query, "unknown", "not_found")
    ranked: list[tuple[int, dict[str, Any]]] = []
    for product in products:
        if not isinstance(product, dict) or not isinstance(product.get("title"), str):
            continue
        if normalized_title(product["title"]) != title:
            continue
        rank = edition_rank_with_language(product.get("language"), product["title"], STORE_LANGUAGE[locale])
        if rank is not None:  # a translated edition is never priced: a cheaper one would show as a false deal
            ranked.append((rank, product))
    for _, product in sorted(ranked, key=lambda pair: pair[0]):  # stable: Audible's order within a rank
        outcome = _priced(query, product, locale, session.domain)
        if outcome is not None:
            return outcome
    # A title match without usable prices is "matched but nothing priceable", not "not sold on Audible".
    return _outcome(query, "skip", "no_offer") if ranked else _outcome(query, "unknown", "no_match")
