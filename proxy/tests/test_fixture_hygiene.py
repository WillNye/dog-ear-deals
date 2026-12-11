"""Recorded fixtures carry no secrets and nothing personal. Failure messages name the file and the rule, never
the matched text, so a leak can't spread into CI logs.

Run locally with DOGEAR_FIXTURE_DENYLIST pointing at a file of personal strings (one per line, kept outside the
repo) for the strong check; without it (CI) only the pattern checks run."""

import json
import os
from pathlib import Path

import pytest

from dogear_proxy.testing.sanitize import Sanitizer, load_denylist, sanitize, scan_text

FIXTURES = Path(__file__).resolve().parent / "fixtures"
# The golden signing vector holds a labeled throwaway RSA key; it is the only file exempt from the scan.
EXEMPT = {FIXTURES / "golden" / "amazon_signature.json"}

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
    assert first["asin"] == "B0TEST00001" == second["asin"]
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
    assert scan_text("Sample Title 1, https://example.invalid/cover.jpg, they.said.so", []) == []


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
    sanitizer = Sanitizer(max_list_items=3)  # one per retailer, pages in order, as the recorder does
    for path in sorted((FIXTURES / retailer).glob("library_page_*.json")):
        data = json.loads(path.read_text(encoding="utf-8"))
        assert sanitizer.sanitize(data) == data, path.name


def _fixture_files() -> list[Path]:
    return sorted(p for p in FIXTURES.rglob("*") if p.is_file() and p not in EXEMPT and p.name != ".DS_Store")


def test_committed_fixtures_are_clean() -> None:
    denylist_path = os.environ.get("DOGEAR_FIXTURE_DENYLIST")
    denylist = load_denylist(Path(denylist_path)) if denylist_path else []
    if denylist_path and not denylist:
        pytest.fail("DOGEAR_FIXTURE_DENYLIST is set but the file is empty or unreadable")
    files = _fixture_files()
    assert files, "no fixtures found"
    hits = []
    for path in files:
        rules = scan_text(path.read_text(encoding="utf-8", errors="replace"), denylist)
        hits.extend(f"{path.relative_to(FIXTURES)}: {rule}" for rule in rules)
    assert hits == []


@pytest.mark.parametrize("retailer", ["audible", "kindle", "chirp", "librofm", "kobo"])
def test_recorded_retailer_has_meta_and_pages(retailer: str) -> None:
    directory = FIXTURES / retailer
    meta = json.loads((directory / "library_meta.json").read_text(encoding="utf-8"))
    files = sorted(p.name for p in directory.glob("library_page_*.json"))
    assert files == sorted(page["file"] for page in meta["pages"])
    assert meta["pages_recorded"] == len(files) >= 1
