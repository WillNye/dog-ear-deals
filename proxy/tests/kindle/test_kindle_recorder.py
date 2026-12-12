"""The Kindle offers recorder keeps exactly what `apply_offer` reads: anything else in a response (per-customer ids,
CSRF tokens, request echoes) never reaches a fixture."""

from pathlib import Path
from types import ModuleType

import pytest

SCRIPTS = Path(__file__).resolve().parents[2] / "scripts"


@pytest.fixture
def recorder(monkeypatch: pytest.MonkeyPatch) -> ModuleType:
    monkeypatch.syspath_prepend(str(SCRIPTS))
    import recorders.kindle as module  # scripts/ is importable only once it is on sys.path

    return module


def test_offers_recording_keeps_only_what_the_op_reads(recorder: ModuleType) -> None:
    body = {
        "httpStatusCode": 200,
        "requestId": "R-123",
        "customerId": "A1CUSTOMER",
        "resources": [
            {
                "asin": "B0TEST0001",
                "sessionId": "S-1",
                "personalizedActionOutput": {
                    "personalizedActions": [
                        {
                            "actionType": "Buy",
                            "csrfToken": "CSRF",
                            "actionId": "A-1",
                            "actionProgram": {"programCode": "KINDLE_UNLIMITED", "displayName": "x"},
                            "offer": {
                                "offerListingId": "L-1",
                                "digitalPrice": {"value": 9.99, "currency": "USD", "formatted": "$9.99"},
                                "fullPrice": {"value": 12.99, "currency": "USD"},
                                "tax": {"shouldDisplayVATEBookPBookDifferenceMessage": False},
                            },
                        },
                        "not an action",
                    ],
                    "personalizedBadgeOutput": {"badge": "x"},
                },
            },
            "not a resource",
        ],
    }
    assert recorder._offers_scrubbed(body) == {
        "resources": [
            {
                "asin": "B0TEST0001",
                "personalizedActionOutput": {
                    "personalizedActions": [
                        {
                            "actionType": "Buy",
                            "actionProgram": {"programCode": "KINDLE_UNLIMITED"},
                            "offer": {
                                "digitalPrice": {"value": 9.99, "currency": "USD"},
                                "fullPrice": {"value": 12.99, "currency": "USD"},
                            },
                        }
                    ]
                },
            }
        ]
    }


def test_offers_recording_of_an_unexpected_body_is_empty(recorder: ModuleType) -> None:
    assert recorder._offers_scrubbed({"error": "x"}) == {}
    assert recorder._offers_scrubbed({"resources": "x"}) == {}


def test_library_recording_hides_how_each_book_was_got_and_read(recorder: ModuleType) -> None:
    """`originType` shows a Kindle Unlimited (or Prime) subscription and `percentageRead` is reading history: the
    recording keeps one fixed sample of each."""
    body = {
        "itemsList": [
            {"asin": "B0TEST0001", "title": "T", "originType": "KINDLE_UNLIMITED", "percentageRead": 37},
            {"asin": "B0TEST0002", "title": "U", "originType": "PRIME_READING"},
            {"asin": "B0TEST0003", "title": "V"},
        ],
        "paginationToken": "2",
    }
    scrubbed = recorder._library_scrubbed(body)
    assert scrubbed["itemsList"] == [
        {"asin": "B0TEST0001", "title": "T", "originType": "PURCHASE", "percentageRead": 0},
        {"asin": "B0TEST0002", "title": "U", "originType": "PURCHASE"},
        {"asin": "B0TEST0003", "title": "V"},
    ]
    assert scrubbed["paginationToken"] == "2"
    assert body["itemsList"][0]["originType"] == "KINDLE_UNLIMITED"  # the input is left alone
