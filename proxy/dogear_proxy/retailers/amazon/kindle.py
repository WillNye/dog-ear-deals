"""Kindle requests (retailers inventory §3.7): the library, ASIN search (KWS) and offers, paced and backed off like
the source app."""

import asyncio
import re
from collections.abc import Awaitable, Callable, Sequence
from typing import Any, Literal

import httpx

from dogear_proxy.contracts import BookQuery, MatchOutcome, OutcomeReason, PriceOutcome
from dogear_proxy.editions import STORE_LANGUAGE, edition_rank
from dogear_proxy.matching import matches, searchable_title
from dogear_proxy.money import REGION_CURRENCY, resolve_currency, to_minor
from dogear_proxy.retailers import GiveUp, LibraryPage
from dogear_proxy.retailers.amazon.locales import AMAZON_LOCALES
from dogear_proxy.retailers.amazon.session import (
    AMAZON_THROTTLING,
    AMAZON_UNEXPECTED,
    REJECTED,
    THROTTLED,
    AmazonSession,
    json_list,
    json_object,
    kindle_host,
    raise_unless_ok,
)
from dogear_proxy.retailers.pacing import PACE_ATTEMPTS, AdaptivePacer
from dogear_proxy.schemas import AmazonTokens, LibraryItem, Locale
from dogear_proxy.stream import OpError

KINDLE_UA = "Mozilla/5.0 (Linux; Android 10; Kindle) AppleWebKit/537.3"
KINDLE_PAGE_SIZE = 50

# The Kindle store's browse node, sent with KWS searches (§10 #22). Only the US node is known; other locales omit it.
KINDLE_STORE_NODES: dict[Locale, str] = {"us": "2671536011"}
KWS_PATH = "/kindle-dbs/kws"

ASIN = re.compile(r"[A-Z0-9]{10}")
"""`contracts.Asin`'s pattern (use with `fullmatch`): what the Kindle ops accept back as `since` or an ASIN to price."""


# The offers endpoint takes comma-separated ASINs; 200 was verified in the source app, 100 keeps headroom.
OFFERS_BATCH_SIZE = 100
OFFERS_HEADERS = {"x-client-id": "kindle-android-deeplink"}


def kindle_store_host(domain: str) -> str:
    return f"www.amazon.{domain}"


def kindle_cookie(tokens: AmazonTokens) -> str:
    """The website cookies plus `x-access-token`. Without them Amazon treats a request as anonymous and
    intermittently 403s (kindle.py:83)."""
    cookies = {**tokens.website_cookies, "x-access-token": tokens.access_token}
    return "; ".join(f"{k}={v}" for k, v in cookies.items())


def kindle_headers(tokens: AmazonTokens) -> dict[str, str]:
    return {"User-Agent": KINDLE_UA, "Accept": "application/json, */*", "Cookie": kindle_cookie(tokens)}


def offers_url(domain: str, asins: Sequence[str]) -> str:
    """The batch offers URL (kindle.py:156). ASINs reach the path only after `contracts.Asin` validated them."""
    return (
        f"https://{kindle_store_host(domain)}/api/bifrost/offers/batch/v1/{','.join(asins)}?ref_=KindleDeepLinkOffers"
    )


def split_query(url: str) -> tuple[str, dict[str, Any]]:
    """`url` without its query, and the query as params: a signed GET rebuilds the URL from params, so a query left
    in the URL would be dropped."""
    parsed = httpx.URL(url)
    return str(parsed.copy_with(query=None)), dict(parsed.params.multi_items())


def kws_params(locale: Locale, title: str) -> dict[str, Any]:
    """The KWS search params (kindle.py:128), in the source's order; `node` only where the store node is known."""
    params: dict[str, Any] = {"userCode": "AndroidKin", "deviceType": "A3VNNDO1I14V03"}
    if (node := KINDLE_STORE_NODES.get(locale)) is not None:
        params["node"] = node
    return params | {"excludedNodes": "", "page": 1, "size": 20, "autoSpellCheck": 1, "rank": "r", "query": title}


async def kindle_get(
    session: AmazonSession,
    pacer: AdaptivePacer,
    url: str,
    params: dict[str, Any],
    extra_headers: dict[str, str] | None = None,
) -> httpx.Response:
    """A paced GET with Kindle's headers (plus `extra_headers`) that backs off on 429/503. Running out of attempts
    fails the op rather than returning a partial library (kindle.py:251: a partial library would surface owned books
    as deals). A paced wait that would pass the op's deadline raises `stream.OutOfBudget`."""
    for attempt in range(1, PACE_ATTEMPTS + 1):
        await pacer.wait_for_slot()
        resp = await session.signed_get(url, params, {**kindle_headers(session.tokens), **(extra_headers or {})})
        if resp.status_code in THROTTLED:
            pacer.throttled()
            if attempt == PACE_ATTEMPTS:
                raise OpError("upstream_error", AMAZON_THROTTLING, retryable=True, upstream_status=resp.status_code)
            continue
        pacer.succeeded()
        return resp
    raise AssertionError("unreachable")


def _kindle_item(raw: Any) -> LibraryItem | None:
    """A library entry as owned, whatever its `originType`: like the source, a Kindle Unlimited or Prime borrow counts
    (its deals are hidden while it is in the library)."""
    if not isinstance(raw, dict) or not isinstance(raw.get("title"), str):
        return None
    authors = raw.get("authors")
    first = authors[0] if isinstance(authors, list) and authors and isinstance(authors[0], str) else ""
    asin = raw.get("asin")
    return LibraryItem(
        retailer="kindle",
        format="ebook",
        title=raw["title"],
        authors=first,  # the source keeps only the first author string (kindle.py get_library)
        ebook_asin=asin if isinstance(asin, str) and asin else None,
        audiobook_isbn=None,
        image_url=None,
    )


async def kindle_library_page(session: AmazonSession, pacer: AdaptivePacer, token: str) -> LibraryPage[str]:
    """`GET read.amazon/kindle-library/search`, 50 per page, newest purchase first; `paginationToken` from the body
    until it is absent. `token` is "" for the first page.

    The source sorts by `recency`; a live check on 2026-12-11 found that order moved by reading activity (older books
    up to 9 places above newer purchases), while `acquisition_desc` is purchase order: the same books, and an exact
    newest-first marker for incremental reads."""
    url = f"https://{kindle_host(session.domain)}/kindle-library/search"
    params: dict[str, Any] = {
        "query": "",
        "libraryType": "BOOKS",
        "sortType": "acquisition_desc",
        "resourceType": "EBOOK",
        "querySize": KINDLE_PAGE_SIZE,
    }
    if token:
        params["paginationToken"] = token
    while True:
        generation = session.generation
        resp = await kindle_get(session, pacer, url, params)
        if resp.status_code not in REJECTED:
            break
        await session.refresh_after_rejection(resp.status_code, generation)
    raise_unless_ok(resp)
    body = json_object(resp)
    items = [item for raw in json_list(body, "itemsList") if (item := _kindle_item(raw)) is not None]
    next_token = body.get("paginationToken")
    if next_token is None:
        return LibraryPage(items=items, next="", more=False)
    if isinstance(next_token, bool) or not isinstance(next_token, int | str) or not str(next_token):
        raise OpError("upstream_error", AMAZON_UNEXPECTED)
    if str(next_token) == token:  # the same token again would loop forever
        raise OpError("upstream_error", AMAZON_UNEXPECTED)
    return LibraryPage(items=items, next=str(next_token), more=True)


# --- store lookups (KWS search, offers): skipped per book instead of failing the op (kindle.py `_get_or_skip`) ----

KINDLE_THROTTLED_MESSAGE = "Amazon is throttling Kindle requests; skipping the remaining Kindle lookups."
KINDLE_REJECTED_MESSAGE = (
    "Amazon rejected the Kindle session; skipping the remaining Kindle lookups. If this keeps happening, sign in to "
    "Amazon again."
)
COVER_URL = "https://m.media-amazon.com/images/I/{}"


async def kindle_paced_get(
    session: AmazonSession,
    pacer: AdaptivePacer,
    give_up: GiveUp,
    url: str,
    params: dict[str, Any],
    extra_headers: dict[str, str],
) -> httpx.Response | None:
    """A paced, signed GET to the Kindle store with the Kindle UA and cookie (website cookies + `x-access-token`).
    Returns None once the batch has given up (port of kindle.py `_get_or_skip`). The source sent no Kindle UA here
    (its httpx default); a live check on 2026-12-11 found the offers endpoint answering current httpx's default UA
    with a 403 page, and the Kindle UA with offers.


    - 429/503 backs off and retries, up to `PACE_ATTEMPTS`; then the batch gives up (`throttled`).
    - 401/403 refreshes once per op run (shared through `session.generation`) and retries. A rejection after that
      refresh gives the batch up (`rejected`). A refresh that is itself refused is the op's `auth_expired`.
    - A pacer wait past the deadline raises `stream.OutOfBudget`. A network error raises the session's retryable
      OpError.
    Any other response is returned as is."""
    while True:
        generation = session.generation
        resp: httpx.Response | None = None
        for attempt in range(1, PACE_ATTEMPTS + 1):
            if give_up.reason is not None:
                return None
            await pacer.wait_for_slot()
            if give_up.reason is not None:  # another book gave up while this one waited for its slot
                return None
            headers = {"User-Agent": KINDLE_UA, "Cookie": kindle_cookie(session.tokens), **extra_headers}
            resp = await session.signed_get(url, params, headers)
            if resp.status_code not in THROTTLED:
                pacer.succeeded()
                break
            pacer.throttled()
            if attempt == PACE_ATTEMPTS:
                await give_up.trip("throttled", "throttled", KINDLE_THROTTLED_MESSAGE)
                return None
        assert resp is not None
        if resp.status_code not in REJECTED:
            return resp
        if generation > 0:  # these tokens came from this run's one refresh (start() or an earlier rejection)
            await give_up.trip("rejected", "kindle_rejected", KINDLE_REJECTED_MESSAGE)
            return None
        await session.refresh_after_rejection(resp.status_code, generation)


def _match(key: str, status: Literal["not_found", "skip"], reason: OutcomeReason) -> MatchOutcome:
    return MatchOutcome(key=key, status=status, reason=reason)


def _authors(raw: object) -> list[str] | None:
    if isinstance(raw, str):
        return [raw]
    if isinstance(raw, list) and all(isinstance(a, str) for a in raw):
        return raw
    return None


async def find_asin(
    session: AmazonSession, pacer: AdaptivePacer, give_up: GiveUp, locale: Locale, query: BookQuery
) -> MatchOutcome:
    """Search KWS for the book's normalized title; a result whose title and authors match gives the ASIN and, from
    its `iFile`, the cover (port of kindle.py:120). Among matches, an edition marked in a language other than the
    store's or English ("(Edizione Italiana)" on amazon.com) is never taken, nor a result whose `handler` names
    another product than `ebook`; unmarked editions come first, then the store's language, then English, each in KWS
    order. No results is `not_found`, results without a usable match
    `no_match`; a failed lookup is a `skip`."""
    title = searchable_title(query.title)
    if title is None:
        return _match(query.key, "not_found", "no_match")
    url = f"https://{kindle_store_host(session.domain)}{KWS_PATH}"
    try:
        resp = await kindle_paced_get(session, pacer, give_up, url, kws_params(locale, title), {})
    except OpError as exc:
        if exc.code != "upstream_error":
            raise
        return _match(query.key, "skip", "unavailable")
    if resp is None:
        return _match(query.key, "skip", give_up.reason or "unavailable")
    if resp.status_code != 200:
        return _match(query.key, "skip", "unavailable")
    try:
        body = resp.json()
    except ValueError:
        return _match(query.key, "skip", "unavailable")
    if not isinstance(body, dict) or not isinstance(body.get("items") or [], list):
        return _match(query.key, "skip", "unavailable")
    results = body.get("items") or []
    if not results:
        return _match(query.key, "not_found", "not_found")
    best: tuple[int, str, str | None] | None = None
    for item in results:
        if not isinstance(item, dict) or not isinstance(item.get("title"), str):
            continue
        authors = _authors(item.get("authors"))
        asin = item.get("asin")
        if authors is None or not isinstance(asin, str) or not ASIN.fullmatch(asin):
            continue
        handler = item.get("handler")
        if isinstance(handler, str) and handler != "ebook":  # another product type (no store node outside us)
            continue
        if not matches(query, item["title"], authors):
            continue
        rank = edition_rank(item["title"], STORE_LANGUAGE[locale])
        if rank is None or (best is not None and rank >= best[0]):
            continue
        i_file = item.get("iFile")
        best = (rank, asin, COVER_URL.format(i_file) if isinstance(i_file, str) and i_file else None)
        if rank == 0:
            break
    if best is None:
        return _match(query.key, "not_found", "no_match")
    return MatchOutcome(key=query.key, status="found", ebook_asin=best[1], image_url=best[2])


# --- offers (kindle.price) -----------------------------------------------------------------------------------------

SINGLE_OFFER_TRIES = 10


class OfferUnavailable(Exception):
    """A single-ASIN offers request failed (an error status, a network error or an unreadable body)."""


def offer_actions(resource: dict[str, Any]) -> list[Any]:
    """`personalizedActionOutput.personalizedActions`, or [] when absent or malformed."""
    output = resource.get("personalizedActionOutput")
    actions = output.get("personalizedActions") if isinstance(output, dict) else None
    return actions if isinstance(actions, list) else []


def _resources(resp: httpx.Response) -> list[dict[str, Any]] | None:
    """The `resources` of a 200 offers response, or None when the response isn't usable."""
    if resp.status_code != 200:
        return None
    try:
        body = resp.json()
    except ValueError:
        return None
    resources = body.get("resources") if isinstance(body, dict) else None
    if resources is None and isinstance(body, dict):
        return []
    return [r for r in resources if isinstance(r, dict)] if isinstance(resources, list) else None


class OfferCache:
    """Offers for `asins[start:]`, fetched in consecutive chunks of `OFFERS_BATCH_SIZE` (kindle.py `prefetch`). The
    first `get` for a chunk fetches it once, under the chunk's lock; a chunk that fails or is given up stays empty,
    so its ASINs fall back to single-ASIN requests."""

    def __init__(
        self, session: AmazonSession, pacer: AdaptivePacer, give_up: GiveUp, asins: Sequence[str], start: int
    ) -> None:
        self._session = session
        self._pacer = pacer
        self._give_up = give_up
        rest = list(asins[start:])
        self._chunks = [rest[i : i + OFFERS_BATCH_SIZE] for i in range(0, len(rest), OFFERS_BATCH_SIZE)]
        self._chunk_of = {asin: n for n, chunk in enumerate(self._chunks) for asin in chunk}
        self._locks = [asyncio.Lock() for _ in self._chunks]
        self._fetched = [False] * len(self._chunks)
        self._offers: dict[str, dict[str, Any]] = {}

    async def get(self, asin: str) -> dict[str, Any] | None:
        n = self._chunk_of.get(asin)
        if n is None:
            return None
        async with self._locks[n]:
            if not self._fetched[n]:
                await self._fetch(self._chunks[n])
                self._fetched[n] = True
        return self._offers.get(asin)

    async def _fetch(self, chunk: list[str]) -> None:
        url, params = split_query(offers_url(self._session.domain, chunk))
        try:
            resp = await kindle_paced_get(self._session, self._pacer, self._give_up, url, params, OFFERS_HEADERS)
        except OpError as exc:
            if exc.code != "upstream_error":
                raise
            return
        wanted = set(chunk)
        for resource in (_resources(resp) if resp is not None else None) or []:
            if resource.get("asin") in wanted:  # never an offer for an ASIN this chunk didn't ask for
                self._offers[resource["asin"]] = resource


async def fetch_single_offer(
    session: AmazonSession,
    pacer: AdaptivePacer,
    give_up: GiveUp,
    sleep: Callable[[float], Awaitable[None]],
    asin: str,
) -> dict[str, Any] | None:
    """The single-ASIN fallback (kindle.py:169): up to 10 tries, a second apart, for a resource with actions. None
    when every try came back without actions, or once the batch has given up. A failed request raises
    `OfferUnavailable`."""
    url, params = split_query(offers_url(session.domain, [asin]))
    for attempt in range(SINGLE_OFFER_TRIES):
        if attempt:
            await sleep(1)
        try:
            resp = await kindle_paced_get(session, pacer, give_up, url, params, OFFERS_HEADERS)
        except OpError as exc:
            if exc.code != "upstream_error":
                raise
            raise OfferUnavailable from None
        if resp is None:
            return None
        resources = _resources(resp)
        if resources is None:
            raise OfferUnavailable
        for resource in resources:
            if resource.get("asin") in (asin, None) and offer_actions(resource):
                return resource
    return None


def _minor(holder: object, currency: str) -> int:
    """`holder["value"]` (an amount in major units) in minor units. Anything else raises `ValueError`."""
    value = holder.get("value") if isinstance(holder, dict) else None
    if isinstance(value, bool) or not isinstance(value, int | float | str):
        raise ValueError("not an amount")  # noqa: TRY004 -- callers treat every bad amount alike
    return to_minor(value, currency)


def apply_offer(asin: str, resource: dict[str, Any], locale: Locale) -> PriceOutcome:
    """The outcome for one offers resource (kindle.py:183-209). A buy action (an offer with `digitalPrice`) prices
    the book: `currentPrice` is `digitalPrice`, `listPrice` is `fullPrice` but never below it (a later buy action
    overwrites an earlier one). A Kindle Unlimited borrow sets `altPrice` 0, and alone is `not_for_sale`.
    `printListPrice` and the savings fields are not used (kindle.py:205). A buy action whose price isn't a usable
    amount is passed over (it never becomes 0); when no buy action has one, the book is `no_offer`."""
    base = {"key": asin, "retailer": "kindle", "format": "ebook"}
    actions = offer_actions(resource)
    if not actions:
        return PriceOutcome.model_validate(base | {"status": "skip", "reason": "no_offer"})
    priced: dict[str, Any] | None = None
    kindle_unlimited = unpriced_buy = False
    for action in actions:
        if not isinstance(action, dict):
            continue
        offer = action.get("offer")
        if not isinstance(offer, dict):
            offer = {}
        if "digitalPrice" in offer:
            digital = offer["digitalPrice"]
            code = digital.get("currency") if isinstance(digital, dict) else None
            currency = resolve_currency(code, None, REGION_CURRENCY[locale])
            try:
                current = _minor(digital, currency)
            except ValueError:
                unpriced_buy = True
                continue
            try:
                full = _minor(offer.get("fullPrice"), currency) or current  # a missing or 0 fullPrice is current
            except ValueError:
                full = current
            priced = {"currency": currency, "current_price": current, "list_price": max(full, current)}
        else:
            program = action.get("actionProgram")
            if isinstance(program, dict) and program.get("programCode") == "KINDLE_UNLIMITED":
                kindle_unlimited = True
    if priced is not None:
        domain = AMAZON_LOCALES[locale].domain
        return PriceOutcome.model_validate(
            base
            | priced
            | {
                "status": "priced",
                "alt_price": 0 if kindle_unlimited else None,
                "product_url": f"https://{kindle_store_host(domain)}/dp/{asin}",
            }
        )
    if kindle_unlimited and not unpriced_buy:  # only a borrow; a buy without a usable price is no_offer
        return PriceOutcome.model_validate(base | {"status": "unknown", "reason": "not_for_sale"})
    return PriceOutcome.model_validate(base | {"status": "skip", "reason": "no_offer"})
