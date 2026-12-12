"""`librofm.findIsbns`: one title search per book, the first result whose normalized title and authors match."""

import logging
from typing import Any

import httpx
import pytest
import respx
from op_helpers import LIBRO_TOKENS, assert_valid, checkpoints, decode_b64_json, fixture, items, run_lines

from dogear_proxy.contracts import MatchOutcome
from dogear_proxy.ops.registry import lookup

URL = "https://libro.fm/api/v11/explore/search"
OP = "librofm.findIsbns"


def logged(caplog: pytest.LogCaptureFixture) -> str:
    """Every log record that would reach production logs: `logs.configure_logging` sets httpx and httpcore to
    WARNING, so only their records below WARNING (the request lines, with URLs) are left out."""
    return "\n".join(
        r.getMessage()
        for r in caplog.records
        if r.levelno >= logging.WARNING or not r.name.startswith(("httpx", "httpcore"))
    )


def book(key: str = "1", title: str = "Sample Title 1", authors: str = "Sample Authors 1") -> dict[str, str]:
    return {"key": key, "title": title, "authors": authors}


async def run(*books: dict[str, str], cursor: str | None = None) -> list[dict[str, Any]]:
    return await run_lines(OP, "librofm", LIBRO_TOKENS, args={"books": list(books or [book()])}, cursor=cursor)


@respx.mock
async def test_librofm_find_isbns_found_from_fixture() -> None:
    body = fixture("librofm", "search_page_1")
    assert isinstance(body["audiobook_collection"]["audiobooks"][0]["isbn"], int)  # a JSON number upstream
    route = respx.get(URL).respond(200, json=body)
    lines = await run(book(title="Sample Title 1: A Subtitle (Unabridged)"))
    assert items(lines) == [
        {
            "key": "1",
            "status": "found",
            "reason": None,
            "ebookAsin": None,
            "audiobookIsbn": "9780000000001",
            "imageUrl": "https://example.invalid/cover.jpg",
        }
    ]
    assert_valid(lines, MatchOutcome)
    assert lines[-1] == {"type": "done"}
    request = route.calls.last.request
    assert dict(request.url.params) == {"q": "Sample Title 1", "searchby": "titles", "sortby": "relevance#results"}
    assert request.headers["authorization"] == "Bearer FAKE-LIBRO-TOKEN"
    assert request.headers["x-librofm-device"] == "sdk_phone_x86_64"


@respx.mock
async def test_librofm_find_isbns_picks_first_matching_result() -> None:
    body = fixture("librofm", "search_page_2")  # three "Sample Title 2" results
    results = body["audiobook_collection"]["audiobooks"]
    results[0]["authors"] = ["Zelda Quorrington"]
    results[2]["authors"] = ["Sample Authors 2"]
    respx.get(URL).respond(200, json=body)
    lines = await run(book(title="Sample Title 2", authors="Sample Authors 2"))
    assert items(lines)[0]["audiobookIsbn"] == "9780000000005"


def same_book_results(*editions: dict[str, Any]) -> dict[str, Any]:
    """A search body whose results all match `book()` on title and authors, one per edition (in relevance order)."""
    template = fixture("librofm", "search_page_1")["audiobook_collection"]["audiobooks"][0]
    results = []
    for edition in editions:
        result = {**template, "audiobook_info": {**template["audiobook_info"]}}
        result["isbn"] = edition["isbn"]
        if "title" in edition:
            result["title"] = edition["title"]
        if "language" in edition:
            result["audiobook_info"]["audio_language"] = edition["language"]
        results.append(result)
    return {"audiobook_collection": {"audiobooks": results, "page": 1, "total_pages": 1}}


NOT_FOUND = {"key": "1", "status": "not_found", "reason": "no_match", "ebookAsin": None, "audiobookIsbn": None}


async def found_isbn(*editions: dict[str, Any]) -> str | None:
    respx.get(URL).respond(200, json=same_book_results(*editions))
    outcome = items(await run())[-1]
    return outcome["audiobookIsbn"] if outcome["status"] == "found" else None


@respx.mock
async def test_librofm_find_isbns_prefers_english_language_field() -> None:
    assert (
        await found_isbn(
            {"isbn": 9781000000001, "language": "ita"},  # excluded: a non-English language field
            {"isbn": 9781000000002},
            {"isbn": 9780000000003, "language": "ENG"},
        )
        == "9780000000003"
    )


@respx.mock
async def test_librofm_find_isbns_prefers_english_isbn_group() -> None:
    assert (
        await found_isbn({"isbn": 9788800000001}, {"isbn": 9791000000002}, {"isbn": 9798000000003}) == "9798000000003"
    )
    assert await found_isbn({"isbn": "3000000001"}, {"isbn": "123456789X"}) == "123456789X"  # ISBN-10 groups


@respx.mock
async def test_librofm_find_isbns_english_979_8_is_kept() -> None:
    assert await found_isbn({"isbn": 9798000000001}) == "9798000000001"


@respx.mock
async def test_librofm_find_isbns_italian_isbn_only_match_is_not_found() -> None:
    respx.get(URL).respond(200, json=same_book_results({"isbn": 9788852153945}))
    assert items(await run()) == [{**NOT_FOUND, "imageUrl": None}]


@respx.mock
@pytest.mark.parametrize(
    "marker",
    [
        "(Edizione Italiana)",
        "(Spanish Edition)",
        "(Edición española)",
        "[German Edition]",
        "(Édition française)",
        "(Deutsche Ausgabe)",
        "(Versão brasileira)",  # from the shared `editions` word lists
        "(Edizione speciale)",
    ],
)
async def test_librofm_find_isbns_edition_marker_with_english_isbn_is_not_found(marker: str) -> None:
    respx.get(URL).respond(200, json=same_book_results({"isbn": 9780000000001, "title": f"Sample Title 1 {marker}"}))
    assert items(await run()) == [{**NOT_FOUND, "imageUrl": None}]


@respx.mock
@pytest.mark.parametrize(
    "marker",
    [
        "(Unabridged Edition)",
        "(Anniversary Edition)",
        "(Movie Tie-In Edition)",
        "(Dune Chronicles, Book 1)",
        "(Illustrated)",
    ],
)
async def test_librofm_find_isbns_english_edition_words_are_not_markers(marker: str) -> None:
    assert await found_isbn({"isbn": 9780000000001, "title": f"Sample Title 1 {marker}"}) == "9780000000001"


@respx.mock
async def test_librofm_find_isbns_english_marked_edition_is_kept() -> None:
    """A marker naming English, such as "(Edición en inglés)", is an English edition (`editions.edition_rank`)."""
    assert await found_isbn({"isbn": 9780000000001, "title": "Sample Title 1 (Edición en inglés)"}) == "9780000000001"


@respx.mock
async def test_librofm_find_isbns_mixed_editions_pick_the_english_one() -> None:
    assert (
        await found_isbn(
            {"isbn": 9788800000001},
            {"isbn": 9781000000002, "title": "Sample Title 1 (Spanish Edition)"},
            {"isbn": 9781000000003, "language": "deu"},
            {"isbn": 9780000000004},
            {"isbn": 9781000000005, "language": "eng"},
        )
        == "9781000000005"  # an English language field wins over an earlier English-group ISBN
    )


@respx.mock
async def test_librofm_find_isbns_first_english_match_without_language_fields() -> None:
    body = same_book_results({"isbn": 9781000000001}, {"isbn": 9780000000002})
    body["audiobook_collection"]["audiobooks"].insert(0, {**body["audiobook_collection"]["audiobooks"][0]})
    body["audiobook_collection"]["audiobooks"][0].update({"isbn": 9780000000009, "authors": ["Zelda Quorrington"]})
    respx.get(URL).respond(200, json=body)
    # The earlier English result doesn't match on authors; among the matches, the first wins.
    assert items(await run())[0]["audiobookIsbn"] == "9781000000001"


@respx.mock
async def test_librofm_find_isbns_found_without_cover() -> None:
    body = fixture("librofm", "search_page_1")
    del body["audiobook_collection"]["audiobooks"][0]["cover_url"]
    respx.get(URL).respond(200, json=body)
    outcome = items(await run())[0]
    assert (outcome["status"], outcome["imageUrl"]) == ("found", None)


@respx.mock
async def test_librofm_search_encodes_hash() -> None:
    route = respx.get(URL).respond(200, json=fixture("librofm", "search_page_1"))
    await run()
    raw_query = route.calls.last.request.url.query.decode()
    assert "sortby=relevance%23results" in raw_query
    assert "#" not in raw_query


@respx.mock
async def test_librofm_find_isbns_no_match() -> None:
    respx.get(URL).respond(200, json=fixture("librofm", "search_page_1"))
    lines = await run(book(authors="Someone Else Entirely"))
    assert items(lines) == [
        {
            "key": "1",
            "status": "not_found",
            "reason": "no_match",
            "ebookAsin": None,
            "audiobookIsbn": None,
            "imageUrl": None,
        }
    ]


@respx.mock
@pytest.mark.parametrize(
    "body",
    [{"audiobook_collection": {"audiobooks": []}}, {"audiobook_collection": {}}, {"audiobook_collection": None}, {}],
)
async def test_librofm_find_isbns_not_found(body: dict[str, Any]) -> None:
    respx.get(URL).respond(200, json=body)
    outcome = items(await run())[0]
    assert (outcome["status"], outcome["reason"]) == ("not_found", "not_found")


@respx.mock
async def test_librofm_find_isbns_matching_result_without_isbn_is_skipped() -> None:
    body = fixture("librofm", "search_page_1")
    first = body["audiobook_collection"]["audiobooks"][0]
    first["isbn"] = None
    respx.get(URL).respond(200, json=body)
    # The next result has the same title and authors; a result without a usable ISBN is never "found".
    assert items(await run())[0]["audiobookIsbn"] == "9780000000002"


@respx.mock
async def test_empty_normalized_title_librofm_no_request() -> None:
    route = respx.get(URL).respond(200, json=fixture("librofm", "search_page_1"))
    lines = await run(book(key="a", title="(Untitled)"), book(key="b", title=": A Novel"))
    assert route.call_count == 0
    assert sorted((i["key"], i["status"], i["reason"]) for i in items(lines)) == [
        ("a", "not_found", "no_match"),
        ("b", "not_found", "no_match"),
    ]
    assert lines[-1] == {"type": "done"}


@respx.mock
@pytest.mark.parametrize("status", [401, 403])
async def test_librofm_find_isbns_401_is_auth_expired(status: int) -> None:
    respx.get(URL).respond(status)
    lines = await run()
    assert items(lines) == []
    assert lines[-1] == {
        "type": "error",
        "code": "auth_expired",
        "message": "Libro.fm session expired",
        "retryable": False,
    }


@respx.mock
@pytest.mark.parametrize(
    "response",
    [
        httpx.Response(500),
        httpx.Response(503, text="SENTINEL-BODY"),
        httpx.Response(200, text="<html>not json</html>"),
        httpx.Response(200, json=[1, 2]),
        httpx.Response(200, json={"audiobook_collection": {"audiobooks": "x"}}),
    ],
)
async def test_librofm_find_isbns_5xx_is_skip_unavailable(response: httpx.Response) -> None:
    respx.get(URL).mock(return_value=response)
    lines = await run()
    assert items(lines) == [
        {
            "key": "1",
            "status": "skip",
            "reason": "unavailable",
            "ebookAsin": None,
            "audiobookIsbn": None,
            "imageUrl": None,
        }
    ]
    assert lines[-1] == {"type": "done"}


@respx.mock
async def test_librofm_find_isbns_network_error_is_skip_unavailable() -> None:
    respx.get(URL).mock(side_effect=httpx.ConnectError("boom"))
    outcome = items(await run())[0]
    assert (outcome["status"], outcome["reason"]) == ("skip", "unavailable")


@respx.mock
async def test_librofm_find_isbns_batch_resumes_from_cursor() -> None:
    respx.get(URL).respond(200, json=fixture("librofm", "search_page_1"))
    books = [book(key=str(n)) for n in range(3)]
    lines = await run(*books)
    assert sorted(i["key"] for i in items(lines)) == ["0", "1", "2"]
    first = checkpoints(lines)[0]
    assert decode_b64_json(first)["index"] == 1
    resumed = await run(*books, cursor=first)
    assert sorted(i["key"] for i in items(resumed)) == ["1", "2"]
    other = await run(book(key="x"), cursor=first)  # a cursor for another book list is rejected
    assert other[-1] == {"type": "error", "code": "bad_request", "message": "invalid cursor", "retryable": False}


@respx.mock
async def test_librofm_logs_nothing_secret(caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.DEBUG)
    respx.get(URL).respond(401, text="SENTINEL-BODY")
    lines = await run(book(title="Secret Query Title"))
    respx.get(URL).respond(500, text="SENTINEL-BODY")
    lines += await run(book(title="Secret Query Title"))
    text = logged(caplog)
    assert '"code": "auth_expired"' in text  # the one op log line is there, and carries no values
    for secret in ("FAKE-LIBRO-TOKEN", "SENTINEL-BODY", "Secret Query Title", "Sample Authors 1"):
        assert secret not in text
    assert "FAKE-LIBRO-TOKEN" not in str(lines)
    assert "SENTINEL-BODY" not in str(lines)


def test_librofm_find_isbns_registration() -> None:
    spec = lookup(OP, 1)
    assert spec.provider == "librofm"
    assert spec.hosts("us") == frozenset({"libro.fm"})
    assert spec.args.__name__ == "BooksArgs"
