"""Op contracts for the wishlist, search and price ops: limits, identifier patterns and outcome invariants."""

import json
from pathlib import Path
from typing import Any

import pytest
from pydantic import BaseModel, ValidationError

from dogear_proxy.contracts import (
    CURSOR_MAX_CHARS,
    MAX_ASINS,
    MAX_BOOKS,
    MAX_ISBNS,
    AudibleLibraryArgs,
    BookQuery,
    BooksArgs,
    DoneState,
    KindleLibraryArgs,
    KindlePriceArgs,
    KoboLibraryArgs,
    KoboSearchArgs,
    LibroPriceArgs,
    MatchOutcome,
    PriceOutcome,
    RemovedBook,
    WishlistArgs,
    WishlistItem,
)


def book(key: str = "k1", title: str = "Dune", authors: str = "Frank Herbert") -> dict[str, Any]:
    return {"key": key, "title": title, "authors": authors}


def priced(**overrides: Any) -> dict[str, Any]:
    return {
        "key": "k1",
        "retailer": "audible",
        "format": "audiobook",
        "status": "priced",
        "currency": "USD",
        "listPrice": 2999,
        "currentPrice": 1499,
        **overrides,
    }


def test_limits() -> None:
    assert (MAX_BOOKS, MAX_ASINS, MAX_ISBNS, CURSOR_MAX_CHARS) == (50, 300, 100, 16_384)


def test_books_args_limits_and_unique_keys() -> None:
    assert len(BooksArgs.model_validate({"books": [book(f"k{i}") for i in range(50)]}).books) == 50
    with pytest.raises(ValidationError):
        BooksArgs.model_validate({"books": [book(f"k{i}") for i in range(51)]})
    with pytest.raises(ValidationError):
        BooksArgs.model_validate({"books": [book("same"), book("same", title="Other")]})
    with pytest.raises(ValidationError):
        BooksArgs.model_validate({"books": []})
    kobo = KoboSearchArgs.model_validate({"books": [book()], "format": "ebook"})
    assert kobo.format == "ebook"
    with pytest.raises(ValidationError):
        KoboSearchArgs.model_validate({"books": [book(), book()], "format": "ebook"})


@pytest.mark.parametrize(
    "query",
    [
        {"key": "", "title": "Dune", "authors": ""},
        {"key": "k" * 65, "title": "Dune", "authors": ""},
        {"key": "a/b", "title": "Dune", "authors": ""},
        {"key": "k1", "title": "", "authors": ""},
        {"key": "k1", "title": "T" * 301, "authors": ""},
        {"key": "k1", "title": "Dune", "authors": "A" * 501},
        {"key": "k1", "title": "Dune"},
    ],
)
def test_book_query_bounds(query: dict[str, Any]) -> None:
    with pytest.raises(ValidationError):
        BookQuery.model_validate(query)


def test_book_query_accepts_edges() -> None:
    q = BookQuery.model_validate({"key": "A_b.c:d-" + "x" * 56, "title": "T" * 300, "authors": ""})
    assert len(q.key) == 64


def test_asin_and_isbn_patterns() -> None:
    assert KindlePriceArgs.model_validate({"asins": ["B0TEST0001"]}).asins == ["B0TEST0001"]
    assert LibroPriceArgs.model_validate({"isbns": ["9780000000001", "123456789X"]}).isbns == [
        "9780000000001",
        "123456789X",
    ]
    assert KindleLibraryArgs.model_validate({"since": "B0TEST0001"}).since == "B0TEST0001"
    for bad in ("b0test0001", "B0TEST00001", "../etc/pass", "B0TEST0001,B0TEST0002", "B0TEST0001\n", "B0TEST#001"):
        with pytest.raises(ValidationError):
            KindlePriceArgs.model_validate({"asins": [bad]})
        with pytest.raises(ValidationError):
            KindleLibraryArgs.model_validate({"since": bad})
    arabic_indic = "".join(chr(0x0660 + int(d)) for d in "9780000000001")
    for bad in ("9781234567897.0", "978-1234567897", "97812345678#", "../978123456", "123456789x", arabic_indic):
        with pytest.raises(ValidationError):
            LibroPriceArgs.model_validate({"isbns": [bad]})


def test_identifier_lists_limits_and_unique() -> None:
    asins = [f"B0TEST{i:04d}" for i in range(301)]
    assert len(KindlePriceArgs.model_validate({"asins": asins[:300]}).asins) == 300
    for bad in (asins, [], ["B0TEST0001", "B0TEST0001"]):
        with pytest.raises(ValidationError):
            KindlePriceArgs.model_validate({"asins": bad})
    isbns = [f"978{i:010d}" for i in range(101)]
    assert len(LibroPriceArgs.model_validate({"isbns": isbns[:100]}).isbns) == 100
    for bad in (isbns, [], ["9780000000001", "9780000000001"]):
        with pytest.raises(ValidationError):
            LibroPriceArgs.model_validate({"isbns": bad})


def test_price_outcome_invariants() -> None:
    with pytest.raises(ValidationError):
        PriceOutcome.model_validate(priced(currency=None))
    with pytest.raises(ValidationError):
        PriceOutcome.model_validate(priced(currency="usd"))
    with pytest.raises(ValidationError):
        PriceOutcome.model_validate(priced(currentPrice=None))
    with pytest.raises(ValidationError):
        PriceOutcome.model_validate(priced(currentPrice=-1))
    with pytest.raises(ValidationError):
        PriceOutcome.model_validate(priced(listPrice=-1))
    with pytest.raises(ValidationError):
        PriceOutcome.model_validate(priced(altPrice=-1))
    with pytest.raises(ValidationError):
        PriceOutcome.model_validate(priced(reason="no_offer"))
    unknown = {"key": "k1", "retailer": "kindle", "format": "ebook", "status": "unknown", "reason": "not_found"}
    assert PriceOutcome.model_validate(unknown).current_price is None
    with pytest.raises(ValidationError):
        PriceOutcome.model_validate({**unknown, "currentPrice": 999})
    with pytest.raises(ValidationError):
        PriceOutcome.model_validate({**unknown, "altPrice": 0})
    with pytest.raises(ValidationError):
        PriceOutcome.model_validate({**unknown, "reason": None})
    with pytest.raises(ValidationError):
        PriceOutcome.model_validate({**unknown, "status": "skip", "reason": None})

    out = PriceOutcome.model_validate(priced(altPrice=0, plusCatalog=True)).model_dump(by_alias=True)
    assert out["listPrice"] == 2999
    assert out["currentPrice"] == 1499
    assert out["altPrice"] == 0
    assert out["plusCatalog"] is True
    assert set(out) == {
        "key",
        "retailer",
        "format",
        "status",
        "reason",
        "currency",
        "listPrice",
        "currentPrice",
        "altPrice",
        "plusCatalog",
        "productUrl",
        "imageUrl",
    }


def test_match_outcome_invariants() -> None:
    found = MatchOutcome.model_validate({"key": "k1", "status": "found", "ebookAsin": "B0TEST0001"})
    assert found.model_dump(by_alias=True)["ebookAsin"] == "B0TEST0001"
    assert MatchOutcome.model_validate({"key": "k1", "status": "found", "audiobookIsbn": "9780000000001"})
    with pytest.raises(ValidationError):  # neither id
        MatchOutcome.model_validate({"key": "k1", "status": "found"})
    with pytest.raises(ValidationError):  # both ids
        MatchOutcome.model_validate(
            {"key": "k1", "status": "found", "ebookAsin": "B0TEST0001", "audiobookIsbn": "9780000000001"}
        )
    with pytest.raises(ValidationError):  # found carries no reason
        MatchOutcome.model_validate({"key": "k1", "status": "found", "ebookAsin": "B0TEST0001", "reason": "no_match"})
    for status in ("not_found", "skip"):
        with pytest.raises(ValidationError):
            MatchOutcome.model_validate({"key": "k1", "status": status})
    assert MatchOutcome.model_validate({"key": "k1", "status": "not_found", "reason": "no_match"}).reason == "no_match"
    with pytest.raises(ValidationError):
        MatchOutcome.model_validate({"key": "k1", "status": "skip", "reason": "made_up"})


def test_kobo_sync_token_too_long_rejected() -> None:
    assert KoboLibraryArgs.model_validate({"syncToken": "T" * 16_384}).sync_token == "T" * 16_384
    with pytest.raises(ValidationError):
        KoboLibraryArgs.model_validate({"syncToken": "T" * 16_385})
    with pytest.raises(ValidationError):
        KoboLibraryArgs.model_validate({"syncToken": ""})
    assert KoboLibraryArgs.model_validate({}).sync_token is None


def test_audible_since() -> None:
    assert AudibleLibraryArgs.model_validate({"since": 1_700_000_000_000}).since == 1_700_000_000_000
    assert AudibleLibraryArgs.model_validate({}).since is None
    with pytest.raises(ValidationError):
        AudibleLibraryArgs.model_validate({"since": -1})


ARGS_MODELS: list[tuple[type[BaseModel], dict[str, Any]]] = [
    (BookQuery, book()),
    (BooksArgs, {"books": [book()]}),
    (KoboSearchArgs, {"books": [book()], "format": "audiobook"}),
    (KindlePriceArgs, {"asins": ["B0TEST0001"]}),
    (LibroPriceArgs, {"isbns": ["9780000000001"]}),
    (WishlistArgs, {}),
    (AudibleLibraryArgs, {}),
    (KindleLibraryArgs, {}),
    (KoboLibraryArgs, {}),
]


@pytest.mark.parametrize(("model", "valid"), ARGS_MODELS, ids=[m.__name__ for m, _ in ARGS_MODELS])
def test_unknown_args_key_rejected(model: type[BaseModel], valid: dict[str, Any]) -> None:
    model.model_validate(valid)
    with pytest.raises(ValidationError):
        model.model_validate({**valid, "unexpectedArg": 1})


def test_wishlist_item_and_done_state_dump_camel_case() -> None:
    item = WishlistItem(
        retailer="kobo_audiobook",
        format="audiobook",
        title="Raw Title: A Novel",
        authors="A, B",
        ebook_asin=None,
        audiobook_isbn="9780000000001",
        image_url=None,
    )
    assert item.model_dump(by_alias=True)["audiobookIsbn"] == "9780000000001"
    state = DoneState(more=True, sync_token="t", only_on_sale=True).model_dump(by_alias=True, exclude_none=True)
    assert state == {"more": True, "syncToken": "t", "onlyOnSale": True}


def test_done_state_carries_every_library_marker() -> None:
    state = DoneState(
        incremental=True,
        newest_asin="B0TEST0001",
        newest_purchase_ms=946684800000,
        removed=[RemovedBook(key="kobo_ebook", title="T", authors="A, B")],
    ).model_dump(by_alias=True, exclude_none=True)
    assert state == {
        "incremental": True,
        "newestAsin": "B0TEST0001",
        "newestPurchaseMs": 946684800000,
        "removed": [{"key": "kobo_ebook", "title": "T", "authors": "A, B"}],
    }
    assert DoneState.model_validate(state).removed == [RemovedBook(key="kobo_ebook", title="T", authors="A, B")]
    with pytest.raises(ValidationError):
        RemovedBook.model_validate({"key": "kobo_magazine", "title": "T", "authors": ""})


def test_done_state_is_exported_with_its_markers() -> None:
    schema = json.loads((Path(__file__).resolve().parents[2] / "schemas" / "proxy.schema.json").read_text())
    defs = schema["$defs"]
    assert {"more", "incremental", "syncToken", "onlyOnSale", "newestAsin", "newestPurchaseMs", "removed"} <= set(
        defs["DoneState"]["properties"]
    )
    assert set(defs["RemovedBook"]["properties"]) == {"key", "title", "authors"}


def test_done_state_fields_are_optional_in_the_schema() -> None:
    """`wire()` leaves absent fields out, so the generated type must say `field?:`, not a required `T | null`. Only
    `syncToken` may be null on the wire (Kobo: the next sync is a full one)."""
    schema = json.loads((Path(__file__).resolve().parents[2] / "schemas" / "proxy.schema.json").read_text())
    done = schema["$defs"]["DoneState"]
    assert not done.get("required")
    nullable = {
        name
        for name, prop in done["properties"].items()
        if prop.get("type") == "null" or {"type": "null"} in prop.get("anyOf", [])
    }
    assert nullable == {"syncToken"}
    generated = (Path(__file__).resolve().parents[2] / "web" / "src" / "schema" / "generated.ts").read_text()
    body = generated.split("export interface DoneState {", 1)[1].split("}", 1)[0]
    assert "  more?: boolean;" in body
    assert "  removed?: RemovedBook[];" in body
    assert "  syncToken?: string | null;" in body


def _largest_batch_request(char: str) -> int:
    """UTF-8 bytes of the largest `BooksArgs` request: 50 books with every field at its limit in `char`, a 6 KB Amazon
    token bundle and a batch cursor."""
    from dogear_proxy.contracts import MAX_BOOKS
    from dogear_proxy.ops.batch import encode_batch_cursor

    books = [{"key": f"{n:064d}", "title": char * 300, "authors": char * 500} for n in range(MAX_BOOKS)]
    body = {
        "op": "kindle.findAsins",
        "v": 1,
        "locale": "us",
        "args": {"books": books},
        "tokens": {"amazon": {"bundle": "t" * 6_000}},
        "cursor": encode_batch_cursor("kindle.findAsins", 49, "0" * 16, {"paceMs": 16_000}),
    }
    return len(json.dumps(body, ensure_ascii=False, separators=(",", ":")).encode())


def test_largest_ascii_batch_fits_the_body_limit_and_non_ascii_does_not() -> None:
    """The contract's limits keep a plain-text batch under the 64 KB body limit; accented or CJK text can pass it, so
    the client must size batches by encoded bytes (contracts module docstring)."""
    from dogear_proxy.app import MAX_BODY_BYTES

    assert _largest_batch_request("a") < MAX_BODY_BYTES
    assert _largest_batch_request("é") > MAX_BODY_BYTES
    assert _largest_batch_request("語") > MAX_BODY_BYTES


def test_stream_line_fields_left_out_when_none_are_optional_in_the_schema() -> None:
    """Lines go out with `exclude_none=True`, so `done.retryAfterMs`, `done.state` and `progress.total` are absent,
    never null, when unset. The generated type must say `field?: T`, not a required `T | null`; each line's `type`
    stays required, so the union still narrows."""
    from dogear_proxy.stream import DoneLine, ProgressLine, encode_line

    assert json.loads(encode_line(DoneLine())) == {"type": "done"}
    assert json.loads(encode_line(ProgressLine(done=3))) == {"type": "progress", "done": 3}
    schema = json.loads((Path(__file__).resolve().parents[2] / "schemas" / "proxy.schema.json").read_text())
    defs = schema["$defs"]
    assert defs["DoneLine"]["required"] == ["type"]
    assert defs["DoneLine"]["properties"]["retryAfterMs"] == {"type": "integer"}
    assert defs["DoneLine"]["properties"]["state"] == {"additionalProperties": True, "type": "object"}
    assert defs["ProgressLine"]["required"] == ["type", "done"]
    assert defs["ProgressLine"]["properties"]["total"] == {"type": "integer"}
    generated = (Path(__file__).resolve().parents[2] / "web" / "src" / "schema" / "generated.ts").read_text()
    done = generated.split("export interface DoneLine {", 1)[1].split("\n}", 1)[0]
    assert "  retryAfterMs?: number;" in done
    assert "  state?: {" in done
    assert '  type: "done";' in done
    progress = generated.split("export interface ProgressLine {", 1)[1].split("\n}", 1)[0]
    assert "  total?: number;" in progress
    assert "  done: number;" in progress
