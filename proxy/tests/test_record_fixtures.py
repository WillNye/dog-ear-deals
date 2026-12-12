"""The fixture recorder refuses to run without a denylist and writes all pages or nothing. Synthetic pages from a
monkeypatched page source: no network, no credential files."""

import importlib
import importlib.util
import json
import sys
from collections.abc import AsyncIterator, Iterator
from pathlib import Path
from types import ModuleType
from typing import Any

import pytest

SCRIPT = Path(__file__).resolve().parent.parent / "scripts" / "record_fixtures.py"
OLD_PAGE = '{"old": true}\n'
OLD_META = '{"old meta": true}\n'


@pytest.fixture
def rf(monkeypatch: pytest.MonkeyPatch) -> Iterator[ModuleType]:
    spec = importlib.util.spec_from_file_location("record_fixtures_under_test", SCRIPT)
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    # Any attempt to read a saved sign-in fails loudly: these tests must never touch credential files.
    monkeypatch.setattr(module.common, "APP_DIR", Path("/nonexistent/credentials"))
    yield module


@pytest.fixture
def denylist(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    path = tmp_path / "denylist.txt"
    path.write_text("Forbidden-Personal-Name\n", encoding="utf-8")
    monkeypatch.setenv("DOGEAR_FIXTURE_DENYLIST", str(path))
    return path


@pytest.fixture
def out_root(tmp_path: Path) -> Path:
    root = tmp_path / "fixtures"
    existing = root / "chirp"
    existing.mkdir(parents=True)
    (existing / "library_page_1.json").write_text(OLD_PAGE, encoding="utf-8")
    (existing / "library_meta.json").write_text(OLD_META, encoding="utf-8")
    return root


def _use_pages(
    rf: ModuleType, monkeypatch: pytest.MonkeyPatch, bodies: list[Any], fail_after: int | None = None
) -> list[int]:
    """Serve `bodies` as pages (each with more=True except the last). Returns a list recording fetches."""
    fetched: list[int] = []

    async def pages(http: Any, endpoint: Any, options: Any) -> AsyncIterator[Any]:
        for index, body in enumerate(bodies):
            if fail_after is not None and index == fail_after:
                raise rf.StopRecording("synthetic HTTP 401")
            fetched.append(index + 1)
            yield rf.Page(body=body, items=list(body.get("items", [])), more=index + 1 < len(bodies))

    endpoint = rf.Endpoint("GET", "https://example.invalid/library", {}, "synthetic")
    monkeypatch.setattr(rf, "_endpoint", lambda retailer, kind: (endpoint, frozenset({"example.invalid"}), pages))
    return fetched


async def record(rf: ModuleType, out_root: Path, kind: str = "library") -> int:
    return int(await rf.record("chirp", kind, 2, out_root, rf.RecordOptions(queries=rf.DEFAULT_QUERIES)))


def _assert_untouched(out_root: Path) -> None:
    directory = out_root / "chirp"
    assert sorted(p.name for p in directory.iterdir()) == ["library_meta.json", "library_page_1.json"]
    assert (directory / "library_page_1.json").read_text(encoding="utf-8") == OLD_PAGE
    assert (directory / "library_meta.json").read_text(encoding="utf-8") == OLD_META


@pytest.mark.parametrize("setting", ["unset", "missing", "empty"])
async def test_refuses_without_denylist(
    rf: ModuleType,
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    out_root: Path,
    capsys: pytest.CaptureFixture[str],
    setting: str,
) -> None:
    if setting == "unset":
        monkeypatch.delenv("DOGEAR_FIXTURE_DENYLIST", raising=False)
    elif setting == "missing":
        monkeypatch.setenv("DOGEAR_FIXTURE_DENYLIST", str(tmp_path / "no-such-file.txt"))
    else:
        empty = tmp_path / "empty.txt"
        empty.write_text("\n", encoding="utf-8")
        monkeypatch.setenv("DOGEAR_FIXTURE_DENYLIST", str(empty))
    fetched = _use_pages(rf, monkeypatch, [{"items": [{"title": "Book"}]}])

    assert await record(rf, out_root) == 1
    assert fetched == []  # refused before any request
    assert "refusing to record" in capsys.readouterr().out
    _assert_untouched(out_root)


async def test_cross_page_survivor_writes_nothing(
    rf: ModuleType, monkeypatch: pytest.MonkeyPatch, denylist: Path, out_root: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    # Page 1 carries the value under a key the sanitizer doesn't know (no whitespace, so it survives there); page 2
    # carries it under `title`, where it is replaced. Only a re-check of page 1 after page 2 catches it.
    _use_pages(
        rf,
        monkeypatch,
        [{"items": [{"code": "Zebulon-Quixote"}]}, {"items": [{"title": "Zebulon-Quixote"}]}],
    )

    assert await record(rf, out_root) == 1
    out = capsys.readouterr().out
    assert "page 1 failed the leak check" in out
    assert "Zebulon" not in out
    _assert_untouched(out_root)


async def test_replaced_number_survivor_writes_nothing(
    rf: ModuleType, monkeypatch: pytest.MonkeyPatch, denylist: Path, out_root: Path
) -> None:
    _use_pages(rf, monkeypatch, [{"items": [{"size_bytes": 904599430, "code": "v904599430"}]}])

    assert await record(rf, out_root) == 1
    _assert_untouched(out_root)


async def test_denylist_hit_writes_nothing(
    rf: ModuleType, monkeypatch: pytest.MonkeyPatch, denylist: Path, out_root: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    _use_pages(rf, monkeypatch, [{"items": [{"code": "ok"}]}, {"items": [{"code": "forbidden-personal-name"}]}])

    assert await record(rf, out_root) == 1
    assert "page 2 failed the leak check (denylist)" in capsys.readouterr().out
    _assert_untouched(out_root)


async def test_fetch_failure_after_first_page_writes_nothing(
    rf: ModuleType, monkeypatch: pytest.MonkeyPatch, denylist: Path, out_root: Path
) -> None:
    _use_pages(rf, monkeypatch, [{"items": [{"title": "One"}]}, {"items": [{"title": "Two"}]}], fail_after=1)

    assert await record(rf, out_root) == 1
    _assert_untouched(out_root)


async def test_clean_recording_writes_every_page(
    rf: ModuleType, monkeypatch: pytest.MonkeyPatch, denylist: Path, out_root: Path
) -> None:
    _use_pages(rf, monkeypatch, [{"items": [{"title": "One"}]}, {"items": [{"title": "Two"}]}])

    assert await record(rf, out_root) == 0
    directory = out_root / "chirp"
    assert sorted(p.name for p in directory.iterdir()) == [
        "library_meta.json",
        "library_page_1.json",
        "library_page_2.json",
    ]
    assert "Sample Title 2" in (directory / "library_page_2.json").read_text(encoding="utf-8")


def test_ctrl_c_ends_with_one_line(
    rf: ModuleType, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    async def interrupted(*args: Any) -> int:
        raise KeyboardInterrupt

    monkeypatch.setattr(rf, "record", interrupted)
    monkeypatch.setattr(sys, "argv", ["record_fixtures.py", "--retailer", "chirp"])

    assert rf.main() == 130
    captured = capsys.readouterr()
    assert captured.out == "chirp: interrupted; nothing written\n"
    assert "Traceback" not in captured.err


async def test_unknown_kind_writes_nothing(
    rf: ModuleType, denylist: Path, out_root: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    # The real `_endpoint`: no recorder registers a `price` kind for Chirp, so nothing is fetched or written.
    assert await record(rf, out_root, "price") == 1
    assert "chirp: no price recorder" in capsys.readouterr().out
    _assert_untouched(out_root)


async def test_kind_prefixes_file_names(
    rf: ModuleType, monkeypatch: pytest.MonkeyPatch, denylist: Path, out_root: Path
) -> None:
    _use_pages(rf, monkeypatch, [{"items": [{"title": "One"}]}])
    (out_root / "chirp" / "wishlist_page_9.json").write_text(OLD_PAGE, encoding="utf-8")  # stale: removed

    assert await record(rf, out_root, "wishlist") == 0
    directory = out_root / "chirp"
    assert sorted(p.name for p in directory.iterdir()) == [
        "library_meta.json",
        "library_page_1.json",
        "wishlist_meta.json",
        "wishlist_page_1.json",
    ]
    assert (directory / "library_page_1.json").read_text(encoding="utf-8") == OLD_PAGE
    assert (directory / "library_meta.json").read_text(encoding="utf-8") == OLD_META
    meta = json.loads((directory / "wishlist_meta.json").read_text(encoding="utf-8"))
    assert meta["kind"] == "wishlist"
    assert "queries" not in meta
    assert [page["file"] for page in meta["pages"]] == ["wishlist_page_1.json"]


async def test_search_meta_records_queries(
    rf: ModuleType, monkeypatch: pytest.MonkeyPatch, denylist: Path, out_root: Path
) -> None:
    _use_pages(rf, monkeypatch, [{"items": []}])

    assert await record(rf, out_root, "search") == 0
    meta = json.loads((out_root / "chirp" / "search_meta.json").read_text(encoding="utf-8"))
    assert meta["kind"] == "search"
    assert meta["queries"] == ["Dune", "Frankenstein", "Treasure Island"]


async def test_denylisted_query_writes_nothing(
    rf: ModuleType, monkeypatch: pytest.MonkeyPatch, denylist: Path, out_root: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    """The meta file is leak-checked too: a query from the maintainer's own lists never reaches `queries`."""
    _use_pages(rf, monkeypatch, [{"items": []}])
    options = rf.RecordOptions(queries=("Dune", "Forbidden-Personal-Name"))

    assert await rf.record("chirp", "search", 2, out_root, options) == 1
    out = capsys.readouterr().out
    assert "meta failed the leak check (denylist)" in out
    assert "Forbidden" not in out
    assert not (out_root / "chirp" / "search_meta.json").exists()
    assert not list((out_root / "chirp").glob("search_page_*.json"))


async def test_denylist_matches_whole_words(
    rf: ModuleType, monkeypatch: pytest.MonkeyPatch, denylist: Path, out_root: Path
) -> None:
    """A longer word that merely starts with a denylisted string, key or value, is not a leak."""
    body = {"items": [{"forbidden-personal-nameActions": [{"code": "forbidden-personal-namesake"}]}]}
    _use_pages(rf, monkeypatch, [body])

    assert await record(rf, out_root) == 0
    page = json.loads((out_root / "chirp" / "library_page_1.json").read_text(encoding="utf-8"))
    assert page == body


async def test_denylisted_key_writes_nothing(
    rf: ModuleType, monkeypatch: pytest.MonkeyPatch, denylist: Path, out_root: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    """An object keyed by a personal string leaks it as surely as a value does, even next to digits or `_`."""
    _use_pages(rf, monkeypatch, [{"items": [{"forbidden-personal-name_2": 1}]}])

    assert await record(rf, out_root) == 1
    assert "page 1 failed the leak check (denylist)" in capsys.readouterr().out
    _assert_untouched(out_root)


async def test_account_kinds_record_kept_counts_and_synthetic_times(
    rf: ModuleType, monkeypatch: pytest.MonkeyPatch, denylist: Path, out_root: Path
) -> None:
    """Library and wishlist recordings don't reveal the account's list size or when anything was bought or added."""
    items = [{"code": f"c{n}", "added_at": f"2025-08-0{n}T10:11:12.345Z"} for n in range(1, 6)]
    _use_pages(rf, monkeypatch, [{"items": items}])

    assert await record(rf, out_root, "wishlist") == 0
    directory = out_root / "chirp"
    page = json.loads((directory / "wishlist_page_1.json").read_text(encoding="utf-8"))
    assert [item["added_at"] for item in page["items"]] == [
        "2000-01-01T00:00:01.000Z",
        "2000-01-01T00:00:02.000Z",
        "2000-01-01T00:00:03.000Z",
    ]
    meta = json.loads((directory / "wishlist_meta.json").read_text(encoding="utf-8"))
    assert meta["pages"][0]["items_in_response"] == meta["pages"][0]["items_recorded"] == 3
    assert "pages_recorded" not in meta
    assert "more_pages_after_last" not in meta


def test_every_retailer_has_a_library_recorder(rf: ModuleType) -> None:
    for retailer in rf.RETAILERS:
        module = importlib.import_module(f"recorders.{retailer}")
        assert "library" in module.SOURCES
