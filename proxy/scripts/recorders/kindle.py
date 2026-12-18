"""Kindle recordings."""

import asyncio
import time
from collections.abc import AsyncIterator
from typing import Any

import httpx
from recorders.common import (
    Endpoint,
    Page,
    PageSource,
    RecordOptions,
    Source,
    StopRecording,
    amazon_domain,
    amazon_get,
    amazon_tokens,
    check_status,
    json_body,
)

from dogear_proxy.http_client import HttpClient
from dogear_proxy.matching import searchable_title
from dogear_proxy.retailers.amazon.auth import ensure_fresh
from dogear_proxy.retailers.amazon.kindle import (
    KINDLE_PAGE_SIZE,
    KINDLE_UA,
    KWS_PATH,
    OFFERS_HEADERS,
    kindle_cookie,
    kindle_headers,
    kindle_store_host,
    kws_params,
    offers_url,
    split_query,
)
from dogear_proxy.schemas import AmazonTokens, Locale
from dogear_proxy.stream import OpError


async def _fresh_tokens(http: HttpClient) -> AmazonTokens:
    """The saved Amazon sign-in with its access token refreshed in memory (Kindle sends it in the Cookie)."""
    tokens = amazon_tokens()
    try:
        fresh = await ensure_fresh(http, tokens, int(time.time() * 1000))
    except OpError as exc:
        raise StopRecording(f"Amazon token refresh failed ({exc.code}, HTTP {exc.upstream_status})") from None
    return fresh or tokens


class _Pacer:
    """The source's pacing: request starts spaced by an interval that doubles on 429/503 (up to 16 s) and eases
    back on success; 4 attempts per request."""

    def __init__(self) -> None:
        self.interval = 0.5

    async def get(
        self, http: HttpClient, tokens: AmazonTokens, url: str, params: dict[str, Any], extra: dict[str, str]
    ) -> httpx.Response:
        for attempt in range(4):
            await asyncio.sleep(self.interval)
            resp = await amazon_get(http, tokens, url, params, extra)
            if resp.status_code not in (429, 503):
                self.interval = max(self.interval * 0.9, 0.5)
                return resp
            self.interval = min(self.interval * 2, 16.0)
            print(f"kindle throttled (HTTP {resp.status_code}), attempt {attempt + 1}; waiting {self.interval:.1f}s")
        return resp


# KWS echoes the request (IP address, user agent, session and query ids) and returns refinement data with browse
# node ids. The op reads only `items`: the recording keeps that and the result count, nothing else.
_KWS_KEEP = ("items", "totalCount")


def _kws_scrubbed(body: dict[str, Any]) -> dict[str, Any]:
    return {key: body[key] for key in _KWS_KEEP if key in body}


def _store_headers(tokens: AmazonTokens) -> dict[str, str]:
    """What the store ops send besides the signature: the Kindle UA and the Cookie."""
    return {"User-Agent": KINDLE_UA, "Cookie": kindle_cookie(tokens)}


async def search_pages(http: HttpClient, endpoint: Endpoint, options: RecordOptions) -> AsyncIterator[Page]:
    tokens = await _fresh_tokens(http)
    pacer = _Pacer()
    for number, query in enumerate(options.queries, start=1):
        title = searchable_title(query)
        if title is None:
            raise StopRecording("a --query has an empty normalized title")
        resp = await pacer.get(http, tokens, endpoint.url, kws_params(tokens.locale, title), _store_headers(tokens))
        check_status("kindle", resp)
        body = json_body("kindle", resp)
        if not isinstance(body, dict):
            raise StopRecording("kindle search returned an unexpected body")
        more = number < len(options.queries)  # one page per query
        yield Page(body=_kws_scrubbed(body), items=list(body.get("items") or []), more=more)


def search() -> tuple[Endpoint, frozenset[str], PageSource]:
    domain = amazon_domain()
    locale = _signin_locale()
    ep = Endpoint(
        "GET",
        f"https://{kindle_store_host(domain)}{KWS_PATH}",
        kws_params(locale, "<normalized title>"),
        "RSA-signed plus Kindle UA and Cookie (website cookies + x-access-token); one request per query; "
        "node only for us. Recorded bodies keep only items and totalCount (the rest echoes the request)",
    )
    return ep, frozenset({kindle_store_host(domain), f"api.amazon.{domain}"}), search_pages


PRICE_ASINS_PER_QUERY = 3


async def price_pages(http: HttpClient, endpoint: Endpoint, options: RecordOptions) -> AsyncIterator[Page]:
    """Per query: a KWS search in memory (not recorded) for up to 3 ASINs, then one batch offers request for them
    and one single-ASIN offers request for the first (both recorded)."""
    tokens = await _fresh_tokens(http)
    domain = amazon_domain()
    pacer = _Pacer()
    for number, query in enumerate(options.queries, start=1):
        title = searchable_title(query)
        if title is None:
            raise StopRecording("a --query has an empty normalized title")
        url = f"https://{kindle_store_host(domain)}{KWS_PATH}"
        resp = await pacer.get(http, tokens, url, kws_params(tokens.locale, title), _store_headers(tokens))
        check_status("kindle", resp)
        found = json_body("kindle", resp)
        results = found.get("items") if isinstance(found, dict) else None
        asins = [i["asin"] for i in results or [] if isinstance(i, dict) and isinstance(i.get("asin"), str)]
        asins = asins[:PRICE_ASINS_PER_QUERY]
        if not asins:
            raise StopRecording("a --query found no Kindle ASINs")
        for page_asins, last in ((asins, False), (asins[:1], number == len(options.queries))):
            url, params = split_query(offers_url(domain, page_asins))
            resp = await pacer.get(http, tokens, url, params, _store_headers(tokens) | OFFERS_HEADERS)
            check_status("kindle", resp)
            body = json_body("kindle", resp)
            if not isinstance(body, dict):
                raise StopRecording("kindle offers returned an unexpected body")
            yield Page(body=_offers_scrubbed(body), items=list(body.get("resources") or []), more=not last)


# The offers response holds per-customer values (CSRF tokens, action and listing ids, request echoes) beside the
# prices. The recording keeps exactly what `apply_offer` reads (an allowlist, so an unknown per-customer key is never
# kept): `resources[].asin` and, per action, `actionType`, `actionProgram.programCode` and the `value`/`currency` of
# `offer.digitalPrice` and `offer.fullPrice`.
_PRICE_FIELDS = ("value", "currency")


def _picked(source: Any, keys: tuple[str, ...]) -> dict[str, Any]:
    return {key: source[key] for key in keys if key in source} if isinstance(source, dict) else {}


def _action_scrubbed(action: dict[str, Any]) -> dict[str, Any]:
    kept = _picked(action, ("actionType",))
    if program := _picked(action.get("actionProgram"), ("programCode",)):
        kept["actionProgram"] = program
    offer = action.get("offer")
    prices = {
        name: _picked(offer.get(name), _PRICE_FIELDS)
        for name in ("digitalPrice", "fullPrice")
        if isinstance(offer, dict) and isinstance(offer.get(name), dict)
    }
    if isinstance(offer, dict):
        kept["offer"] = prices
    return kept


def _resource_scrubbed(resource: dict[str, Any]) -> dict[str, Any]:
    kept = _picked(resource, ("asin",))
    output = resource.get("personalizedActionOutput")
    actions = output.get("personalizedActions") if isinstance(output, dict) else None
    if isinstance(actions, list):
        kept["personalizedActionOutput"] = {
            "personalizedActions": [_action_scrubbed(a) for a in actions if isinstance(a, dict)]
        }
    return kept


def _offers_scrubbed(body: Any) -> dict[str, Any]:
    resources = body.get("resources") if isinstance(body, dict) else None
    if not isinstance(resources, list):
        return {}
    return {"resources": [_resource_scrubbed(r) for r in resources if isinstance(r, dict)]}


def price() -> tuple[Endpoint, frozenset[str], PageSource]:
    domain = amazon_domain()
    ep = Endpoint(
        "GET",
        offers_url(domain, ["<ASIN>", "<ASIN>"]),
        {},
        "RSA-signed plus Kindle UA, Cookie (website cookies + x-access-token) and x-client-id: "
        "kindle-android-deeplink. Per query: a KWS search (not recorded) for up to 3 ASINs, then a batch request for "
        "them and a single-ASIN request for the first. Recorded bodies keep only what the op reads: resources[].asin "
        "and each action's actionType, actionProgram.programCode and offer digitalPrice/fullPrice value and currency",
    )
    return ep, frozenset({kindle_store_host(domain), f"api.amazon.{domain}"}), price_pages


def _signin_locale() -> Locale:
    try:
        return amazon_tokens().locale
    except StopRecording:
        return "us"


# Library items say how each book was got (`originType`: a Kindle Unlimited or Prime borrow shows a subscription)
# and how far it was read. The op reads neither; the recording keeps one fixed sample of each.
_LIBRARY_SAMPLES: dict[str, Any] = {"originType": "PURCHASE", "percentageRead": 0}


def _library_scrubbed(body: Any) -> Any:
    items = body.get("itemsList") if isinstance(body, dict) else None
    if not isinstance(items, list):
        return body
    scrubbed = [
        {key: _LIBRARY_SAMPLES.get(key, value) for key, value in item.items()} if isinstance(item, dict) else item
        for item in items
    ]
    return body | {"itemsList": scrubbed}


async def library_pages(http: HttpClient, endpoint: Endpoint, options: RecordOptions) -> AsyncIterator[Page]:
    tokens = amazon_tokens()
    try:
        fresh = await ensure_fresh(http, tokens, int(time.time() * 1000))
    except OpError as exc:
        raise StopRecording(f"Amazon token refresh failed ({exc.code}, HTTP {exc.upstream_status})") from None
    tokens = fresh or tokens
    extra = kindle_headers(tokens)
    pagination_token: int | None = None
    interval = 0.5
    while True:
        params = dict(endpoint.params)
        if pagination_token:
            params["paginationToken"] = pagination_token
        for attempt in range(4):  # the source's pacing: back off on 429/503, 4 attempts
            await asyncio.sleep(interval)
            resp = await amazon_get(http, tokens, endpoint.url, params, extra)
            if resp.status_code not in (429, 503):
                break
            interval = min(interval * 2, 16.0)
            print(f"kindle throttled (HTTP {resp.status_code}), attempt {attempt + 1}; waiting {interval:.1f}s")
        check_status("kindle", resp)
        body = json_body("kindle", resp)
        more = "paginationToken" in body
        yield Page(body=_library_scrubbed(body), items=list(body.get("itemsList") or []), more=more)
        if not more:
            return
        pagination_token = int(body["paginationToken"])


def library() -> tuple[Endpoint, frozenset[str], PageSource]:
    domain = amazon_domain()
    ep = Endpoint(
        "GET",
        f"https://read.amazon.{domain}/kindle-library/search",
        {
            "query": "",
            "libraryType": "BOOKS",
            "sortType": "acquisition_desc",
            "resourceType": "EBOOK",
            "querySize": KINDLE_PAGE_SIZE,
        },
        "RSA-signed plus Kindle UA and Cookie (website cookies + x-access-token); "
        "paginationToken from the body, continue while present. originType and percentageRead are fixed samples",
    )
    return ep, frozenset({f"read.amazon.{domain}", f"api.amazon.{domain}"}), library_pages


SOURCES: dict[str, Source] = {"library": library, "search": search, "price": price}
