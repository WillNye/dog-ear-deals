"""Recorded fixtures carry no secrets and nothing personal. Failure messages name the file and the rule, never
the matched text, so a leak can't spread into CI logs.

Run locally with DOGEAR_FIXTURE_DENYLIST pointing at a file of personal strings (one per line, kept outside the
repo) for the strong check; without it (CI) only the pattern checks run."""

import json
import os
import re
from pathlib import Path
from typing import Any

import pytest

from dogear_proxy.testing.sanitize import (
    ACCOUNT_KINDS,
    TOKEN_PATTERNS,
    Sanitizer,
    load_denylist,
    sanitize,
    scan_json,
    scan_text,
)

FIXTURES = Path(__file__).resolve().parent / "fixtures"
# The golden signing vector holds a labeled throwaway RSA key; it is the only file exempt from the scan.
EXEMPT = {FIXTURES / "golden" / "amazon_signature.json"}
GOLDEN_TOOLS = Path(__file__).resolve().parents[2] / "tools" / "golden"
# These generators hold labeled fixed test values (a hex serial, a throwaway key): only the token-shape rules are
# waived for them. The denylist and email rules still apply.
TOKEN_SHAPES_WAIVED = {GOLDEN_TOOLS / "amazon_oauth.py", GOLDEN_TOOLS / "amazon_signature.py"}

JWT = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.c2lnbmF0dXJlLXZhbHVl"
ACCESS = "Atna|EwICIAvF5nRRealLookingButSyntheticAccessToken"
HEX = "a3f9" * 10
B64 = "QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVphYmNkZWZnaGlqa2xtbm9w"


def test_sanitize_redacts_tokens_and_titles() -> None:
    raw = {
        "total_results": 201,
        "paginationToken": 50,
        "nextToken": B64,
        "items": [
            {
                "title": "A Very Real Book Title",
                "subtitle": "The Subtitle",
                "asin": "B0ABCDE123",
                "isbn": "9781234567897",
                "authors": [{"asin": "1234567897", "name": "Jane Q. Author"}],
                "narrators": ["Nick Narrator"],
                "description": "A blurb that names the book.",
                "product_images": {"500": "https://m.media-amazon.com/images/I/51abc.jpg"},
                "cover_url": "//covers.libro.fm/9781234567897_1120.jpg",
                "productUrl": "https://www.amazon.com/dp/B0ABCDE123?ref=personal",
                "order_id": "112-1234567-1234567",
                "customer_email": "someone@example.com",
                "note": f"contact someone@example.com, token {JWT}",
                "access": ACCESS,
                "hex": HEX,
                "price": 14.99,
                "is_finished": False,
                "release_date": "2020-01-02",
            },
            {
                "title": "A Very Real Book Title",
                "asin": "B0ABCDE123",
                "isbn": 9781111111113,
                "duration": 54321,
                "publication_date": "2024-03-12T00:00:00.000Z",
                "org": "Some Local Bookshop",
                "page_size": 50,
            },
            {"title": "Second Book"},
            {"title": "Fourth Book Dropped"},
            {"title": "Fifth Book Dropped"},
        ],
        "jwt": JWT,
    }
    out = sanitize(raw)

    assert out["total_results"] == 201
    assert out["paginationToken"] == 50
    assert out["nextToken"] == "PAGE-TOKEN-1"  # a secret-looking cursor keeps its place, not its value
    assert len(out["items"]) == 3
    first, second, third = out["items"]
    assert first["title"] == "Sample Title 1"
    assert second["title"] == "Sample Title 1"  # the same value maps to the same sample
    assert third["title"] == "Sample Title 2"
    assert first["subtitle"] == "Sample Subtitle 1"
    assert first["asin"] == "B0TEST0001" == second["asin"]
    assert first["isbn"] == "9780000000001"
    assert first["authors"][0]["name"] == "Sample Name 1"
    assert first["authors"][0]["asin"] != "1234567897"
    assert first["narrators"] == ["Sample Narrators 1"]
    assert first["description"] == "Sample Description 1"
    assert first["product_images"]["500"] == "https://example.invalid/cover.jpg"
    assert first["cover_url"] == "//example.invalid/cover.jpg"  # protocol-relative stays protocol-relative
    assert first["productUrl"].startswith("https://example.invalid/")
    assert "1234567" not in first["order_id"]
    assert first["customer_email"] == "Sample Customer_email 1"
    assert first["note"] == "REDACTED"
    assert first["access"] == "REDACTED"
    assert first["hex"] == "REDACTED"
    assert out["jwt"] == "REDACTED"
    assert first["price"] == 14.99
    assert first["is_finished"] is False
    assert first["release_date"] == "2000-01-01"  # a book's dates can identify it
    assert second["isbn"] == 9780000000001 + 1  # numeric ISBNs stay numeric
    assert second["duration"] != 54321
    assert second["publication_date"] == "2000-01-01T00:00:00.000Z"
    assert second["org"] == "Sample Org 1"
    assert second["page_size"] == 50

    text = repr(out)
    for secret in (
        "A Very Real",
        "Jane Q.",
        "Nick Narrator",
        "someone@",
        "9781234567897",
        "B0ABCDE123",
        "m.media",
        "54321",
    ):
        assert secret not in text
    assert scan_text(text, []) == []


def test_sanitize_replaces_kws_image_file() -> None:
    out = sanitize(
        {"items": [{"iFile": "51RealCoverId.jpg"}, {"iFile": "61OtherCoverId.jpg"}, {"iFile": "51RealCoverId.jpg"}]}
    )
    assert out["items"][0]["iFile"] == "sample-image-1.jpg"
    assert out["items"][1]["iFile"] == "sample-image-2.jpg"
    assert out["items"][2]["iFile"] == "sample-image-1.jpg"


def test_sanitize_respects_max_list_items() -> None:
    assert sanitize(list(range(10)), max_list_items=2) == [0, 1]


def test_scanner_flags_planted_secrets() -> None:
    assert "jwt" in scan_text(f'{{"t": "{JWT}"}}', [])
    assert "amazon-token" in scan_text(ACCESS, [])
    assert "amazon-token" not in scan_text("Atna|FAKE-ACCESS-TOKEN", [])  # labeled placeholders are fine
    assert "hex" in scan_text(HEX, [])
    assert "base64" in scan_text(B64, [])
    assert "email" in scan_text("mail me at someone@example.com", [])
    assert "denylist" in scan_text("A Book By SOMEBODY Famous", ["somebody"])
    assert "denylist" in scan_text("by o'somebody, famous", ["o'somebody"])
    assert scan_text("Sample Title 1, https://example.invalid/cover.jpg, they.said.so", []) == []


def test_denylist_matches_whole_words() -> None:
    assert scan_text("zebulonizedActionOutput", ["zebulon"]) == []  # a structural name that starts with an entry
    assert scan_text("a zebulon here", ["zebulon"]) == ["denylist"]
    assert scan_text("Zebulon.", ["zebulon"]) == ["denylist"]
    assert scan_text("prezebulonic", ["zebulon"]) == []
    assert scan_text("Jane Q. Author wrote", ["jane q. author"]) == ["denylist"]


def test_denylist_entries_match_next_to_digits_and_underscores() -> None:
    """Handles often look like `zebulon88` or `user_zebulon`: only letters end a word."""
    assert scan_text("zebulon88", ["zebulon"]) == ["denylist"]
    assert scan_text("user_zebulon", ["zebulon"]) == ["denylist"]
    assert scan_text("2zebulon_", ["zebulon"]) == ["denylist"]
    assert scan_text("zebulonizedActionOutput", ["zebulon"]) == []
    assert scan_text("userzebulon", ["zebulon"]) == []


def test_json_scan_checks_keys_and_values_as_whole_words() -> None:
    assert scan_json({"zebulonActions": [{"zebulonized": 1}]}, ["zebulon"]) == []  # structure, not a leak
    assert scan_json({"Zebulon Smith": {"n": 1}}, ["zebulon smith"]) == ["denylist"]  # keyed by a personal string
    assert scan_json({"by_zebulon": 1}, ["zebulon"]) == ["denylist"]
    assert scan_json({"title": "The Zebulon Book"}, ["zebulon"]) == ["denylist"]
    assert scan_json({"a": ["x", {"b": "Zebulon"}]}, ["zebulon"]) == ["denylist"]
    assert scan_json({"t": f"token {JWT}"}, []) == ["jwt"]
    assert scan_json({"someone@example.com": 1}, []) == ["email"]


def test_account_sanitizer_replaces_every_timestamp() -> None:
    sanitizer = Sanitizer(account=True)
    out = sanitizer.sanitize(
        {
            "purchase_date": "2025-08-01T10:11:12.345Z",
            "LastModified": "2025-08-12T21:33:17.0000000Z",
            "finishedAt": "2025-08-01T10:11:12.345Z",  # the same moment maps to the same fake
            "day": "2025-08-03",
            "kept": "2000-01-01T00:00:09Z",
        }
    )
    assert out == {
        "purchase_date": "2000-01-01T00:00:01.000Z",
        "LastModified": "2000-01-01T00:00:02.0000000Z",
        "finishedAt": "2000-01-01T00:00:01.000Z",
        "day": "2000-01-01",
        "kept": "2000-01-01T00:00:09Z",
    }
    assert Sanitizer(account=True).sanitize(out) == out  # a fixed point
    assert sanitize({"created_at": "2025-08-01T10:11:12Z"}) == {"created_at": "2025-08-01T10:11:12Z"}  # catalog kinds


def test_sanitize_replaces_unrecognized_free_text() -> None:
    out = sanitize(
        {
            "gift_message": "Happy birthday from your aunt",
            "shippingAddress": "12 Some Street",
            "bio": "Short bio",
            "format_type": "unabridged",
            "status": "Active",
        }
    )
    assert out["gift_message"] == "Sample Text 1"
    assert out["shippingAddress"] == "Sample Text 2"
    assert out["bio"] == "Sample Text 3"
    assert out["format_type"] == "unabridged"  # codes and enums have no whitespace and stay
    assert out["status"] == "Active"


def test_sanitize_redacts_secret_named_keys() -> None:
    out = sanitize(
        {
            "password": "hunter2",
            "client_secret": "abc",
            "Cookie": "k=v",
            "x-adp-signature": "sig",
            "credentials": {"pin": "1234"},
            "private_key": "short",
            "secretCode": 123456,
            "is_private": True,
        }
    )
    assert out["password"] == "REDACTED"
    assert out["client_secret"] == "REDACTED"
    assert out["Cookie"] == "REDACTED"
    assert out["x-adp-signature"] == "REDACTED"
    assert out["private_key"] == "REDACTED"
    assert out["secretCode"] == "REDACTED"
    assert out["is_private"] is True
    assert out["credentials"] == {"pin": "1234"}  # containers recurse; leaves are judged by their own key


def test_sanitize_tracks_replaced_numbers() -> None:
    sanitizer = Sanitizer()
    sanitizer.sanitize({"size_bytes": 904599430, "order_id": 1122334455})
    assert {"904599430", "1122334455"} <= sanitizer.replaced


@pytest.mark.parametrize("retailer", ["audible", "kindle", "chirp", "librofm", "kobo"])
def test_committed_fixtures_are_unchanged_by_sanitize(retailer: str) -> None:
    """The committed pages are a fixed point of the current rules (incl. the whitespace rule)."""
    sanitizer = Sanitizer(max_list_items=3, account=True)  # one per retailer, pages in order, as the recorder does
    for path in sorted((FIXTURES / retailer).glob("library_page_*.json")):
        data = json.loads(path.read_text(encoding="utf-8"))
        assert sanitizer.sanitize(data) == data, path.name


def _fixture_files() -> list[Path]:
    return sorted(p for p in FIXTURES.rglob("*") if p.is_file() and p not in EXEMPT and p.name != ".DS_Store")


def _denylist() -> list[str]:
    denylist_path = os.environ.get("DOGEAR_FIXTURE_DENYLIST")
    denylist = load_denylist(Path(denylist_path)) if denylist_path else []
    if denylist_path and not denylist:
        pytest.fail("DOGEAR_FIXTURE_DENYLIST is set but the file is empty or unreadable")
    return denylist


def _scan_file(path: Path, denylist: list[str]) -> list[str]:
    """JSON files: the denylist reads each key and string value as whole words (`scan_json`); every other rule reads
    the whole text."""
    text = path.read_text(encoding="utf-8", errors="replace")
    if path.suffix == ".json":
        return scan_json(json.loads(text), denylist)
    return scan_text(text, denylist)


def test_committed_fixtures_are_clean() -> None:
    denylist = _denylist()
    files = _fixture_files()
    assert files, "no fixtures found"
    hits: list[str] = []
    for path in files:
        hits.extend(f"{path.relative_to(FIXTURES)}: {rule}" for rule in _scan_file(path, denylist))
    assert hits == []


def _account_files(suffix: str) -> list[Path]:
    return sorted(p for kind in ACCOUNT_KINDS for p in FIXTURES.glob(f"*/{kind}_{suffix}"))


def test_account_fixtures_hold_no_account_times() -> None:
    """Library and wishlist pages are the maintainer's own account: every timestamp in them is synthetic."""
    files = _account_files("page_*.json")
    assert files
    for path in files:
        text = path.read_text(encoding="utf-8")
        dates = re.findall(r'"(\d{4})-\d{2}-\d{2}', text)
        assert set(dates) <= {"2000"}, path.relative_to(FIXTURES)
        assert _epoch_times(json.loads(text)) == [], path.relative_to(FIXTURES)


# Keys that name a time ("purchase_date", "addedTimestamp", "created_at", "DateAdded", "newestPurchaseMs"). Only
# these are checked for epoch numbers: elsewhere a 10-digit id or ISBN-10 can look like one.
_TIME_KEY = re.compile(r"(?i:date|time|stamp)|(?:_at|At|_on|On|_ms|Ms|_utc|Utc)$")
# Seconds after the synthetic day (2000-01-02) and before 2100, alone or as milliseconds.
_EPOCH_SECONDS = (946_771_200, 4_102_444_800)


def _epoch_times(obj: Any, key: str = "") -> list[str]:
    """Keys whose value is an epoch time (seconds or milliseconds, a number or a digit string) after 2000-01-01."""
    if isinstance(obj, dict):
        return [hit for k, v in obj.items() for hit in _epoch_times(v, str(k))]
    if isinstance(obj, list):
        return [hit for v in obj for hit in _epoch_times(v, key)]
    if not _TIME_KEY.search(key) or isinstance(obj, bool):
        return []
    digits = isinstance(obj, str) and re.fullmatch(r"\d{10}(?:\d{3})?(?:\.\d+)?", obj)
    if not (digits or isinstance(obj, int | float)):
        return []
    value = float(obj)
    low, high = _EPOCH_SECONDS
    return [key] if low <= value < high or low * 1000 <= value < high * 1000 else []


def test_epoch_time_check_finds_numeric_dates() -> None:
    body = {
        "items": [
            {"purchase_date": 1733700000, "addedTimestamp": "1733700000000", "isbn": "1733700000"},
            {"createdAt": 1733700000123.0, "durationMs": 36_000_000, "DateAdded": 946_684_801, "count": 1733700000},
        ]
    }
    assert _epoch_times(body) == ["purchase_date", "addedTimestamp", "createdAt"]


def test_kindle_library_fixtures_hide_subscriptions_and_reading() -> None:
    """`originType` would show a Kindle Unlimited or Prime subscription; `percentageRead` is reading history."""
    files = sorted((FIXTURES / "kindle").glob("library_page_*.json"))
    assert files
    for path in files:
        for item in json.loads(path.read_text(encoding="utf-8"))["itemsList"]:
            assert item.get("originType", "PURCHASE") == "PURCHASE", path.relative_to(FIXTURES)
            assert item.get("percentageRead", 0) == 0, path.relative_to(FIXTURES)


def test_account_fixtures_hold_no_list_sizes() -> None:
    """Their metas give only the kept counts, never how many books the account's list holds: no page count or
    `more` flag, which with the page size would bound it (2 pages of 50 and no more: 51-100 books)."""
    files = _account_files("meta.json")
    assert files
    for path in files:
        meta = json.loads(path.read_text(encoding="utf-8"))
        assert not {"pages_recorded", "more_pages_after_last"} & set(meta), path.relative_to(FIXTURES)
        for page in meta["pages"]:
            assert page["items_in_response"] == page["items_recorded"] <= 3, path.relative_to(FIXTURES)


def test_golden_tools_are_clean() -> None:
    """Golden generators and vectors (tools/golden) carry synthetic inputs only, inline CSV exports included."""
    denylist = _denylist()
    files = sorted(
        p for p in GOLDEN_TOOLS.rglob("*") if p.is_file() and p.name != ".DS_Store" and "__pycache__" not in p.parts
    )
    assert any(p.parent.name == "vectors" for p in files), "no golden vectors found"
    hits: list[str] = []
    for path in files:
        rules = _scan_file(path, denylist)
        if path in TOKEN_SHAPES_WAIVED:
            rules = [rule for rule in rules if rule not in TOKEN_PATTERNS]
        hits.extend(f"{path.relative_to(GOLDEN_TOOLS)}: {rule}" for rule in rules)
    assert hits == []


@pytest.mark.parametrize("retailer", ["audible", "kindle", "chirp", "librofm", "kobo"])
def test_recorded_retailer_has_meta_and_pages(retailer: str) -> None:
    directory = FIXTURES / retailer
    meta = json.loads((directory / "library_meta.json").read_text(encoding="utf-8"))
    files = sorted(p.name for p in directory.glob("library_page_*.json"))
    assert files == sorted(page["file"] for page in meta["pages"])
    assert len(files) >= 1


def test_default_recording_queries_are_public_titles() -> None:
    """The recorder's default queries go into committed metas: none may come from the maintainer's own lists."""
    import importlib.util

    spec = importlib.util.spec_from_file_location(
        "record_fixtures_queries", FIXTURES.parents[1] / "scripts" / "record_fixtures.py"
    )
    assert spec and spec.loader
    record_fixtures = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(record_fixtures)
    assert record_fixtures.DEFAULT_QUERIES == ("Dune", "Frankenstein", "Treasure Island")
    assert scan_json(list(record_fixtures.DEFAULT_QUERIES), _denylist()) == []
