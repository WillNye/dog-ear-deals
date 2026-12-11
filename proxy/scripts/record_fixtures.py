"""Record sanitized library pages from a retailer as test fixtures, using the desktop app's saved sign-ins.

Usage: uv run python scripts/record_fixtures.py --retailer {audible,kindle,chirp,librofm,kobo} [--pages 2]

Reads `~/Library/Application Support/TBR Deal Finder/{audible,chirp,librofm,kobo}.json` (never writes them) and makes
the same read-only library requests the library ops make (retailers inventory §3.5, §3.7, §4, §5, §6.5). Each response
is sanitized in memory and checked for leaks before anything is written; raw responses never touch disk. Writes
`tests/fixtures/<retailer>/library_page_<n>.json` and `library_meta.json`.

Safety rules:
- Only counts, page numbers, status codes and paths are printed. Never token, cookie or response values; errors are
  reported by type and status only.
- Kobo tokens are never refreshed (that would rotate the desktop app's refresh token). A Kobo 401 stops the recording.
- The Amazon access token (needed for Kindle's cookie) is refreshed in memory only.
- DOGEAR_FIXTURE_DENYLIST must name a non-empty denylist file; without it the script refuses to run.
- All or nothing per retailer: every page is fetched and sanitized in memory, then every page is re-checked against
  the final set of replaced values and the denylist. Any failure writes nothing and exits 1.
"""

import argparse
import asyncio
import json
import math
import os
import sys
import time
from collections.abc import AsyncIterator, Callable
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path
from textwrap import dedent
from typing import Any

import httpx

from dogear_proxy.http_client import HttpClient
from dogear_proxy.retailers import kobo
from dogear_proxy.retailers.amazon.auth import ensure_fresh, sign_request
from dogear_proxy.retailers.amazon.locales import AMAZON_LOCALES
from dogear_proxy.retailers.chirp import AUTH_ERROR_CODES, CHIRP_HOST, CHIRP_UA, CHIRP_URL
from dogear_proxy.retailers.librofm import LIBRO_HEADERS, LIBRO_HOST
from dogear_proxy.schemas import AmazonTokens
from dogear_proxy.stream import OpError
from dogear_proxy.testing.sanitize import Sanitizer, load_denylist, scan_text

APP_DIR = Path.home() / "Library" / "Application Support" / "TBR Deal Finder"
FIXTURES = Path(__file__).resolve().parent.parent / "tests" / "fixtures"
RETAILERS = ("audible", "kindle", "chirp", "librofm", "kobo")
MAX_LIST_ITEMS = 3
MIN_LEAK_LEN = 6

AUDIBLE_PAGE_SIZE = 1000
AUDIBLE_RESPONSE_GROUPS = "contributors, media, product_attrs, product_desc, product_extended_attrs"
AMAZON_DEFAULT_HEADERS = {"Accept": "application/json", "Accept-Charset": "utf-8", "Content-Type": "application/json"}
KINDLE_UA = "Mozilla/5.0 (Linux; Android 10; Kindle) AppleWebKit/537.3"
KINDLE_PAGE_SIZE = 50
CHIRP_PAGE_SIZE = 15
CHIRP_LIBRARY_QUERY = dedent("""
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
KOBO_SYNC_PARAMS = {"DownloadUrlFilter": "Generic", "PrioritizeRecentReads": "false"}


class StopRecording(Exception):
    """Stop this retailer. The message is printed, so it must never contain a token or response value."""


@dataclass
class Page:
    body: Any
    items: list[Any]
    more: bool
    response_headers: dict[str, str] = field(default_factory=dict)


@dataclass
class Endpoint:
    method: str
    url: str
    params: dict[str, Any]
    notes: str


def _load(name: str) -> dict[str, Any]:
    path = APP_DIR / f"{name}.json"
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise StopRecording(f"no usable saved sign-in at {path} ({type(exc).__name__})") from None
    if not isinstance(data, dict):
        raise StopRecording(f"unexpected saved sign-in format in {path}")
    return data


def _amazon_tokens() -> AmazonTokens:
    raw = _load("audible")
    device = raw.get("device_info") or {}
    try:
        return AmazonTokens(
            locale=raw["locale_code"],
            adp_token=raw["adp_token"],
            device_private_key=raw["device_private_key"],
            access_token=raw["access_token"],
            access_token_expires_ms=0,  # forces an in-memory refresh where the access token is used (Kindle)
            refresh_token=raw["refresh_token"],
            website_cookies=raw["website_cookies"],
            store_authentication_cookie=raw.get("store_authentication_cookie"),
            device_serial=str(device.get("device_serial_number", "")),
        )
    except (KeyError, TypeError, ValueError) as exc:  # a ValidationError would echo input values: type only
        raise StopRecording(f"could not read the saved Amazon sign-in ({type(exc).__name__})") from None


def _check_status(retailer: str, resp: httpx.Response) -> None:
    if resp.status_code != 200:
        raise StopRecording(f"{retailer} returned HTTP {resp.status_code}")


def _json(retailer: str, resp: httpx.Response) -> Any:
    try:
        return resp.json()
    except ValueError:
        raise StopRecording(f"{retailer} returned a non-JSON body") from None


async def _amazon_get(
    http: HttpClient, tokens: AmazonTokens, url: str, params: dict[str, Any], extra: dict[str, str]
) -> httpx.Response:
    full = httpx.URL(url, params=params)
    now = datetime.now(UTC).replace(tzinfo=None)
    signed = sign_request("GET", full.raw_path.decode("ascii"), "", tokens.adp_token, tokens.device_private_key, now)
    return await http.request("GET", str(full), headers={**AMAZON_DEFAULT_HEADERS, **signed, **extra})


async def audible_pages(http: HttpClient, endpoint: Endpoint) -> AsyncIterator[Page]:
    tokens = _amazon_tokens()
    page = 1
    while True:
        resp = await _amazon_get(http, tokens, endpoint.url, {**endpoint.params, "page": page}, {})
        _check_status("audible", resp)
        body = _json("audible", resp)
        # The source reads `total_results` from the body (default 1). Record the Total-Count header too, if any.
        total_pages = math.ceil(int(body.get("total_results", 1)) / AUDIBLE_PAGE_SIZE)
        counts = {k: resp.headers[k] for k in ("total-count",) if k in resp.headers}
        items = list(body.get("items") or [])
        yield Page(body=body, items=items, more=page + 1 <= total_pages, response_headers=counts)
        page += 1


async def kindle_pages(http: HttpClient, endpoint: Endpoint) -> AsyncIterator[Page]:
    tokens = _amazon_tokens()
    try:
        fresh = await ensure_fresh(http, tokens, int(time.time() * 1000))
    except OpError as exc:
        raise StopRecording(f"Amazon token refresh failed ({exc.code}, HTTP {exc.upstream_status})") from None
    tokens = fresh or tokens
    cookies = {**tokens.website_cookies, "x-access-token": tokens.access_token}
    extra = {
        "User-Agent": KINDLE_UA,
        "Accept": "application/json, */*",
        "Cookie": "; ".join(f"{k}={v}" for k, v in cookies.items()),
    }
    pagination_token: int | None = None
    interval = 0.5
    while True:
        params = dict(endpoint.params)
        if pagination_token:
            params["paginationToken"] = pagination_token
        for attempt in range(4):  # the source's pacing: back off on 429/503, 4 attempts
            await asyncio.sleep(interval)
            resp = await _amazon_get(http, tokens, endpoint.url, params, extra)
            if resp.status_code not in (429, 503):
                break
            interval = min(interval * 2, 16.0)
            print(f"kindle throttled (HTTP {resp.status_code}), attempt {attempt + 1}; waiting {interval:.1f}s")
        _check_status("kindle", resp)
        body = _json("kindle", resp)
        more = "paginationToken" in body
        yield Page(body=body, items=list(body.get("itemsList") or []), more=more)
        if not more:
            return
        pagination_token = int(body["paginationToken"])


async def chirp_pages(http: HttpClient, endpoint: Endpoint) -> AsyncIterator[Page]:
    token = (((_load("chirp").get("data") or {}).get("signIn") or {}).get("user") or {}).get("token")
    if not token:
        raise StopRecording("the saved Chirp sign-in has no token")
    headers = {
        "Accept": "application/json",
        "Content-Type": "application/json",
        "User-Agent": CHIRP_UA,
        "authorization": f"Bearer {token}",
    }
    page = 1
    while True:
        resp = await http.request(
            "POST",
            endpoint.url,
            headers=headers,
            json={
                "query": CHIRP_LIBRARY_QUERY,
                "variables": {"page": page, "pageSize": CHIRP_PAGE_SIZE},
                "operationName": "AndroidCurrentUserAudiobooks",
            },
        )
        _check_status("chirp", resp)
        body = _json("chirp", resp)
        codes = {e.get("code") for e in body.get("errors") or [] if isinstance(e, dict)}
        if codes & AUTH_ERROR_CODES:
            raise StopRecording("Chirp rejected the saved sign-in; sign in again in the desktop app")
        items = list((body.get("data") or {}).get("currentUserAudiobooks") or [])
        yield Page(body=body, items=items, more=bool(items))
        page += 1


async def librofm_pages(http: HttpClient, endpoint: Endpoint) -> AsyncIterator[Page]:
    token = _load("librofm").get("access_token")
    if not token:
        raise StopRecording("the saved Libro.fm sign-in has no token")
    headers = {**LIBRO_HEADERS, "authorization": f"Bearer {token}"}
    page = 1
    while True:
        resp = await http.request("GET", endpoint.url, headers=headers, params={"page": page})
        if resp.status_code == 401:  # unlike the source app, never delete librofm.json
            raise StopRecording("Libro.fm rejected the saved sign-in (401); sign in again in the desktop app")
        _check_status("librofm", resp)
        body = _json("librofm", resp)
        yield Page(body=body, items=list(body.get("audiobooks") or []), more=page + 1 <= int(body["total_pages"]))
        page += 1


async def kobo_pages(http: HttpClient, endpoint: Endpoint) -> AsyncIterator[Page]:
    token = _load("kobo").get("AccessToken")
    if not token:
        raise StopRecording("the saved Kobo sign-in has no access token")
    sync_token = ""
    while True:
        resp = await http.request(
            "GET",
            endpoint.url,
            params=endpoint.params,
            headers={
                "User-Agent": kobo.USER_AGENT,
                "Accept": "application/json",
                "Authorization": f"Bearer {token}",
                "x-kobo-synctoken": sync_token,
            },
        )
        if resp.status_code == 401:
            raise StopRecording(
                "Kobo rejected the saved access token (401). Not refreshing: that would rotate the desktop app's "
                "refresh token. Open the desktop app so it refreshes its Kobo sign-in, then rerun."
            )
        _check_status("kobo", resp)
        body = _json("kobo", resp)
        sync = resp.headers.get("x-kobo-sync", "")
        sync_token = resp.headers.get("x-kobo-synctoken", "")
        more = sync.lower() == "continue"
        headers = {"x-kobo-sync": sync, "x-kobo-synctoken": sync_token}
        yield Page(body=body, items=list(body) if isinstance(body, list) else [], more=more, response_headers=headers)


def _amazon_domain() -> str:
    try:
        locale = _load("audible")["locale_code"]
        return AMAZON_LOCALES[locale].domain
    except (KeyError, StopRecording):
        return "com"


PageSource = Callable[[HttpClient, Endpoint], AsyncIterator[Page]]


def _endpoint(retailer: str) -> tuple[Endpoint, frozenset[str], PageSource]:
    if retailer == "audible":
        domain = _amazon_domain()
        ep = Endpoint(
            "GET",
            f"https://api.audible.{domain}/1.0/library",
            {"num_results": AUDIBLE_PAGE_SIZE, "response_groups": AUDIBLE_RESPONSE_GROUPS},
            "RSA-signed (x-adp-*); page starts at 1; total_pages = ceil(total_results / num_results)",
        )
        return ep, frozenset({f"api.audible.{domain}"}), audible_pages
    if retailer == "kindle":
        domain = _amazon_domain()
        ep = Endpoint(
            "GET",
            f"https://read.amazon.{domain}/kindle-library/search",
            {
                "query": "",
                "libraryType": "BOOKS",
                "sortType": "recency",
                "resourceType": "EBOOK",
                "querySize": KINDLE_PAGE_SIZE,
            },
            "RSA-signed plus Kindle UA and Cookie (website cookies + x-access-token); "
            "paginationToken from the body, continue while present",
        )
        return ep, frozenset({f"read.amazon.{domain}", f"api.amazon.{domain}"}), kindle_pages
    if retailer == "chirp":
        ep = Endpoint(
            "POST",
            CHIRP_URL,
            {"operationName": "AndroidCurrentUserAudiobooks", "pageSize": CHIRP_PAGE_SIZE},
            "GraphQL; page starts at 1; stop at the first empty page",
        )
        return ep, frozenset({CHIRP_HOST}), chirp_pages
    if retailer == "librofm":
        ep = Endpoint("GET", f"https://{LIBRO_HOST}/api/v11/library", {}, "page starts at 1; stop after total_pages")
        return ep, frozenset({LIBRO_HOST}), librofm_pages
    if retailer == "kobo":
        ep = Endpoint(
            "GET",
            f"{kobo.STORE_API}/v1/library/sync",
            KOBO_SYNC_PARAMS,
            "request header x-kobo-synctoken (empty first); next token from the response header; continue while "
            "response header x-kobo-sync is 'continue' (headers per page are in pages[].response_headers)",
        )
        return ep, frozenset({kobo.STORE_HOST}), kobo_pages
    raise ValueError(retailer)


def _leak_check(sanitizer: Sanitizer, text: str, denylist: list[str]) -> list[str]:
    problems = list(scan_text(text, denylist))
    lowered = text.lower()
    survivors = sum(
        1 for original in sanitizer.replaced if len(original) >= MIN_LEAK_LEN and original.lower() in lowered
    )
    if survivors:
        problems.append(f"{survivors} replaced value(s) still present")
    return problems


def _dump(obj: Any) -> str:
    return json.dumps(obj, indent=2, ensure_ascii=False) + "\n"


DENYLIST_REQUIRED = (
    "DOGEAR_FIXTURE_DENYLIST must name a non-empty denylist file (one personal string per line, kept outside the "
    "repo); refusing to record without it"
)


def _required_denylist() -> list[str] | None:
    path = os.environ.get("DOGEAR_FIXTURE_DENYLIST")
    return (load_denylist(Path(path)) or None) if path else None


async def _collect(
    retailer: str, max_pages: int, endpoint: Endpoint, http: HttpClient, pages: PageSource, sanitizer: Sanitizer
) -> tuple[list[tuple[str, str]], list[dict[str, Any]], bool]:
    """Fetch and sanitize every page in memory. Raises on any failure; nothing is written here."""
    texts: list[tuple[str, str]] = []
    page_meta: list[dict[str, Any]] = []
    more = False
    async for page in pages(http, endpoint):
        number = len(texts) + 1
        body = sanitizer.sanitize(page.body)
        headers = {
            k: (sanitizer.page_token(v) if k == "x-kobo-synctoken" and v else v)
            for k, v in page.response_headers.items()
        }
        texts.append((_dump(body), _dump(headers)))
        entry: dict[str, Any] = {
            "file": f"library_page_{number}.json",
            "items_in_response": len(page.items),
            "items_recorded": min(len(page.items), MAX_LIST_ITEMS),
        }
        if headers:
            entry["response_headers"] = headers
        page_meta.append(entry)
        more = page.more
        print(f"{retailer} page {number}: {len(page.items)} items (kept {entry['items_recorded']})")
        if not page.more or number >= max_pages:
            break
    return texts, page_meta, more


async def record(retailer: str, max_pages: int, out_root: Path) -> int:
    """Record one retailer, all or nothing: any fetch error or leak-check failure writes nothing and returns 1."""
    denylist = _required_denylist()
    if denylist is None:
        print(f"{retailer}: {DENYLIST_REQUIRED}")
        return 1
    endpoint, hosts, pages = _endpoint(retailer)
    sanitizer = Sanitizer(max_list_items=MAX_LIST_ITEMS)
    http = HttpClient(hosts, timeout_s=60.0)
    try:
        texts, page_meta, more = await _collect(retailer, max_pages, endpoint, http, pages, sanitizer)
    except StopRecording as exc:
        texts = []
        print(f"{retailer}: stopped: {exc}")
    except OpError as exc:
        texts = []
        print(f"{retailer}: stopped: {exc.code} (HTTP {exc.upstream_status})")
    except (httpx.HTTPError, KeyError, TypeError, ValueError, AttributeError) as exc:
        texts = []
        print(f"{retailer}: stopped: {type(exc).__name__}")
    finally:
        await http.aclose()
    if not texts:
        print(f"{retailer}: nothing written; existing fixtures left as they were")
        return 1

    # Check every page against the final set of replaced values: a value first replaced on a later page must not
    # survive on an earlier one.
    for number, (body_text, headers_text) in enumerate(texts, start=1):
        problems = _leak_check(sanitizer, body_text + headers_text, denylist)
        if problems:
            print(f"{retailer}: page {number} failed the leak check ({'; '.join(problems)})")
            print(f"{retailer}: nothing written; existing fixtures left as they were")
            return 1

    out = out_root / retailer
    out.mkdir(parents=True, exist_ok=True)
    for stale in out.glob("library_page_*.json"):
        stale.unlink()
    for number, (body_text, _) in enumerate(texts, start=1):
        path = out / f"library_page_{number}.json"
        path.write_text(body_text, encoding="utf-8")
        print(f"wrote {path}")
    meta = {
        "retailer": retailer,
        "method": endpoint.method,
        "endpoint": endpoint.url,
        "params": endpoint.params,
        "notes": endpoint.notes,
        "recorded_at": datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "max_list_items": MAX_LIST_ITEMS,
        "pages_recorded": len(texts),
        "more_pages_after_last": more,
        "pages": page_meta,
    }
    meta_path = out / "library_meta.json"
    meta_path.write_text(_dump(meta), encoding="utf-8")
    print(f"wrote {meta_path}")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--retailer", choices=RETAILERS, required=True)
    parser.add_argument("--pages", type=int, default=2)
    parser.add_argument("--out", type=Path, default=FIXTURES)
    args = parser.parse_args()
    try:
        return asyncio.run(record(args.retailer, max(1, args.pages), args.out))
    except KeyboardInterrupt:
        print(f"{args.retailer}: interrupted; nothing written")
        return 130
    except Exception as exc:  # noqa: BLE001 -- never print a traceback: messages could carry response values
        print(f"{args.retailer}: failed: {type(exc).__name__}")
        return 1


if __name__ == "__main__":
    sys.exit(main())
