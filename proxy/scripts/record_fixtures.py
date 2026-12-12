"""Record sanitized retailer responses as test fixtures, using the desktop app's saved sign-ins.

Usage: uv run python scripts/record_fixtures.py --retailer {audible,kindle,chirp,librofm,kobo}
           [--kind {library,wishlist,search,price}] [--pages N] [--query TITLE ...] [--out DIR]

Reads `~/Library/Application Support/TBR Deal Finder/{audible,chirp,librofm,kobo}.json` (never writes them) and makes
the same read-only requests the ops make (retailers inventory §3.5, §3.7, §4, §5, §6.5). Each response is sanitized in
memory and checked for leaks before anything is written; raw responses never touch disk. Writes
`tests/fixtures/<retailer>/<kind>_page_<n>.json` and `<kind>_meta.json`. The requests per retailer and kind live in
`scripts/recorders/<retailer>.py` (`SOURCES`).

`--query` (repeatable) gives the titles that search and price recordings look up. They must be public book titles,
never titles from the maintainer's own lists; the default is a few well-known titles. `--pages` defaults to 2, or to
one page per query for search and price.

Safety rules:
- Only counts, page numbers, status codes and paths are printed. Never token, cookie or response values; errors are
  reported by type and status only.
- Kobo tokens are never refreshed (that would rotate the desktop app's refresh token). A Kobo 401 stops the recording.
- The Amazon access token (needed for Kindle's cookie) is refreshed in memory only.
- DOGEAR_FIXTURE_DENYLIST must name a non-empty denylist file; without it the script refuses to run.
- All or nothing per retailer and kind: every page is fetched and sanitized in memory, then every page is re-checked
  against the final set of replaced values and the denylist. Any failure writes nothing and exits 1.
"""

import argparse
import asyncio
import importlib
import json
import os
import sys
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import httpx

sys.path.insert(0, str(Path(__file__).resolve().parent))  # `recorders` sits next to this script

from recorders import common
from recorders.common import Endpoint, Page, PageSource, RecordOptions, StopRecording

from dogear_proxy.http_client import HttpClient
from dogear_proxy.stream import OpError
from dogear_proxy.testing.sanitize import ACCOUNT_KINDS, Sanitizer, load_denylist, scan_json

__all__ = ["Endpoint", "Page", "RecordOptions", "StopRecording", "common"]

FIXTURES = Path(__file__).resolve().parent.parent / "tests" / "fixtures"
RETAILERS = ("audible", "kindle", "chirp", "librofm", "kobo")
KINDS = ("library", "wishlist", "search", "price")
QUERY_KINDS = frozenset({"search", "price"})
DEFAULT_QUERIES = ("Dune", "Frankenstein", "Treasure Island")  # public titles, off the maintainer's own lists
DEFAULT_PAGES = 2
MAX_LIST_ITEMS = 3
MIN_LEAK_LEN = 6


def _endpoint(retailer: str, kind: str) -> tuple[Endpoint, frozenset[str], PageSource] | None:
    """The retailer's recorder for `kind`, or None when it has none."""
    module = importlib.import_module(f"recorders.{retailer}")
    source = module.SOURCES.get(kind)
    return None if source is None else source()


def _leak_check(sanitizer: Sanitizer, text: str, denylist: list[str]) -> list[str]:
    """The leak rules `text` (one or more JSON documents written by `_dump`) breaks, and how many replaced values
    survive in it. The denylist reads JSON keys and string values as whole words (`scan_json`)."""
    problems: list[str] = []
    for document in _documents(text):
        problems += [rule for rule in scan_json(document, denylist) if rule not in problems]
    lowered = text.lower()
    survivors = sum(
        1 for original in sanitizer.replaced if len(original) >= MIN_LEAK_LEN and original.lower() in lowered
    )
    if survivors:
        problems.append(f"{survivors} replaced value(s) still present")
    return problems


def _dump(obj: Any) -> str:
    return json.dumps(obj, indent=2, ensure_ascii=False) + "\n"


def _documents(text: str) -> list[Any]:
    """The JSON documents in `text`, one or more `_dump` outputs joined together."""
    decoder, documents, index = json.JSONDecoder(), [], 0
    while (index := len(text) - len(text[index:].lstrip())) < len(text):
        document, index = decoder.raw_decode(text, index)
        documents.append(document)
    return documents


DENYLIST_REQUIRED = (
    "DOGEAR_FIXTURE_DENYLIST must name a non-empty denylist file (one personal string per line, kept outside the "
    "repo); refusing to record without it"
)


def _required_denylist() -> list[str] | None:
    path = os.environ.get("DOGEAR_FIXTURE_DENYLIST")
    return (load_denylist(Path(path)) or None) if path else None


async def _collect(
    retailer: str,
    kind: str,
    max_pages: int,
    endpoint: Endpoint,
    http: HttpClient,
    pages: PageSource,
    options: RecordOptions,
    sanitizer: Sanitizer,
) -> tuple[list[tuple[str, str]], list[dict[str, Any]], bool]:
    """Fetch and sanitize every page in memory. Raises on any failure; nothing is written here. An account list
    (`ACCOUNT_KINDS`) records only the kept count, never the list's size."""
    texts: list[tuple[str, str]] = []
    page_meta: list[dict[str, Any]] = []
    more = False
    async for page in pages(http, endpoint, options):
        number = len(texts) + 1
        body = sanitizer.sanitize(page.body)
        headers = {
            k: (sanitizer.page_token(v) if k == "x-kobo-synctoken" and v else v)
            for k, v in page.response_headers.items()
        }
        texts.append((_dump(body), _dump(headers)))
        entry: dict[str, Any] = {
            "file": f"{kind}_page_{number}.json",
            "items_in_response": len(page.items),
            "items_recorded": min(len(page.items), MAX_LIST_ITEMS),
        }
        if kind in ACCOUNT_KINDS:
            entry["items_in_response"] = entry["items_recorded"]
        if headers:
            entry["response_headers"] = headers
        page_meta.append(entry)
        more = page.more
        print(f"{retailer} {kind} page {number}: kept {entry['items_recorded']} items")
        if not page.more or number >= max_pages:
            break
    return texts, page_meta, more


async def record(retailer: str, kind: str, max_pages: int, out_root: Path, options: RecordOptions) -> int:
    """Record one retailer's `kind`, all or nothing: a missing recorder, any fetch error or a leak-check failure
    writes nothing and returns 1. Only `<kind>_*` files are replaced."""
    denylist = _required_denylist()
    if denylist is None:
        print(f"{retailer}: {DENYLIST_REQUIRED}")
        return 1
    found = _endpoint(retailer, kind)
    if found is None:
        print(f"{retailer}: no {kind} recorder")
        return 1
    endpoint, hosts, pages = found
    sanitizer = Sanitizer(max_list_items=MAX_LIST_ITEMS, account=kind in ACCOUNT_KINDS)
    http = HttpClient(hosts, timeout_s=60.0)
    try:
        texts, page_meta, more = await _collect(retailer, kind, max_pages, endpoint, http, pages, options, sanitizer)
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

    meta: dict[str, Any] = {
        "retailer": retailer,
        "kind": kind,
        "method": endpoint.method,
        "endpoint": endpoint.url,
        "params": endpoint.params,
        "notes": endpoint.notes,
    }
    if kind in QUERY_KINDS:
        meta["queries"] = list(options.queries)  # public titles only (see --query)
    meta |= {"recorded_at": datetime.now(UTC).strftime("%Y-%m-%dT%H:%M:%SZ"), "max_list_items": MAX_LIST_ITEMS}
    if kind not in ACCOUNT_KINDS:  # with the page size, a page count and `more` flag would bound the list's size
        meta |= {"pages_recorded": len(texts), "more_pages_after_last": more}
    meta["pages"] = page_meta
    meta_text = _dump(meta)
    # The meta repeats the queries (public titles that the pages' sanitized results may also have held), so only the
    # leak rules apply here, not the replaced-value check.
    problems = scan_json(meta, denylist)
    if problems:
        print(f"{retailer}: meta failed the leak check ({'; '.join(problems)})")
        print(f"{retailer}: nothing written; existing fixtures left as they were")
        return 1

    out = out_root / retailer
    out.mkdir(parents=True, exist_ok=True)
    for stale in out.glob(f"{kind}_page_*.json"):
        stale.unlink()
    for number, (body_text, _) in enumerate(texts, start=1):
        path = out / f"{kind}_page_{number}.json"
        path.write_text(body_text, encoding="utf-8")
        print(f"wrote {path}")
    meta_path = out / f"{kind}_meta.json"
    meta_path.write_text(meta_text, encoding="utf-8")
    print(f"wrote {meta_path}")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description=(__doc__ or "").split("\n\n")[0])
    parser.add_argument("--retailer", choices=RETAILERS, required=True)
    parser.add_argument("--kind", choices=KINDS, default="library")
    parser.add_argument("--pages", type=int, default=None, help="default: 2, or one per query for search and price")
    parser.add_argument("--query", action="append", default=None, help="a public book title (repeatable)")
    parser.add_argument("--out", type=Path, default=FIXTURES)
    args = parser.parse_args()
    queries = tuple(args.query) if args.query else DEFAULT_QUERIES
    default_pages = len(queries) if args.kind in QUERY_KINDS else DEFAULT_PAGES
    pages = max(1, args.pages if args.pages is not None else default_pages)
    try:
        return asyncio.run(record(args.retailer, args.kind, pages, args.out, RecordOptions(queries=queries)))
    except KeyboardInterrupt:
        print(f"{args.retailer}: interrupted; nothing written")
        return 130
    except Exception as exc:  # noqa: BLE001 -- never print a traceback: messages could carry response values
        print(f"{args.retailer}: failed: {type(exc).__name__}")
        return 1


if __name__ == "__main__":
    sys.exit(main())
