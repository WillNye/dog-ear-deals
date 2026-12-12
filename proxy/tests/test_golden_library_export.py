"""Shape and coverage of the `library_export` golden vectors (tools/golden/vectors, web-contracts §5.3).

The proxy never parses reading-app exports: Plan 3's `parseExport` is tested against these vectors. This file checks
the envelope, that each case's `kind` is what the web's kind detection (Plan 3 Decision 4) reports for its headers,
and pins the behaviours the vectors exist to cover, so a regeneration that loses one fails here."""

import csv
import io
import json
import re
from pathlib import Path
from typing import Any

import pytest

PATH = Path(__file__).resolve().parents[2] / "tools/golden/vectors/library_export.json"
KINDS = {"storygraph", "goodreads", "hardcover", "custom"}
KEBAB = re.compile(r"^[a-z0-9]+(?:-[a-z0-9]+)*$")


def load() -> dict[str, Any]:
    data: dict[str, Any] = json.loads(PATH.read_text(encoding="utf-8"))
    return data


def by_id() -> dict[str, dict[str, Any]]:
    return {case["id"]: case for case in load()["cases"]}


def csv_of(case_id: str) -> str:
    text: str = by_id()[case_id]["args"][0]["csv"]
    return text


def titles(case_id: str) -> list[str]:
    return [book["title"] for book in by_id()[case_id]["expected"]]


def books(case_id: str) -> list[tuple[str, str]]:
    return [(book["title"], book["authors"]) for book in by_id()[case_id]["expected"]]


def detect_kind(headers: list[str]) -> str | None:
    names = set(headers)
    if "Title" not in names or not names & {"Author", "Authors"}:
        return None
    if "Bookshelves" in names:
        return "goodreads"
    if {"Read Status", "Authors"} <= names and names & {"ISBN/UID", "Moods", "Pace", "Star Rating"}:
        return "storygraph"
    if {"Status", "Author"} <= names and "Read Status" not in names:
        return "hardcover"
    return "custom"


def test_envelope() -> None:
    data = load()
    assert set(data) == {"name", "version", "source", "cases"}
    assert data["name"] == "library_export"
    assert data["version"] == 1
    assert data["source"] == {
        "repo": "tbr-deal-finder",
        "commit": "9cedd96",
        "function": "tbr_deal_finder.tracked_books._library_export_tbr_books",
        "libs": {"Unidecode": "1.4.0"},
    }
    ids = [case["id"] for case in data["cases"]]
    assert len(ids) == len(set(ids)) >= 20
    assert all(KEBAB.fullmatch(i) for i in ids)
    assert PATH.read_text(encoding="utf-8") == json.dumps(data, indent=2, ensure_ascii=False) + "\n"


@pytest.mark.parametrize("case", load()["cases"], ids=[case["id"] for case in load()["cases"]])
def test_case_shape_and_kind(case: dict[str, Any]) -> None:
    assert set(case) == {"id", "args", "expected"}
    (arg,) = case["args"]
    assert set(arg) == {"kind", "csv"}
    assert arg["kind"] in KINDS
    assert "libby" not in arg["csv"].lower()
    rows = [row for row in csv.reader(io.StringIO(arg["csv"].removeprefix("﻿"), newline="")) if row]
    assert detect_kind(rows[0]) == arg["kind"]
    assert len(rows) >= 2  # the web parser returns ok only with a data row
    assert isinstance(case["expected"], list)
    for book in case["expected"]:
        assert set(book) == {"title", "authors"}
        assert isinstance(book["title"], str) and isinstance(book["authors"], str)


def test_every_kind_is_covered() -> None:
    assert {case["args"][0]["kind"] for case in load()["cases"]} == KINDS


def test_file_shapes_are_covered() -> None:
    texts = [case["args"][0]["csv"] for case in load()["cases"]]
    assert any(t.startswith("﻿") for t in texts)
    assert any("\r\n" in t for t in texts)
    assert any("\r" in t and "\n" not in t for t in texts)
    assert any("\n\n" in t or "\r\n\r\n" in t for t in texts)  # blank lines between or after rows
    assert any('"to-read' in t and t.endswith('"to-read') for t in texts)  # unterminated final quote


def test_read_status_filtering_per_app() -> None:
    assert titles("storygraph-read-statuses") == ["The Salt Archive", "Paper Orchards"]
    assert titles("storygraph-nothing-to-read") == []
    shelves = titles("goodreads-shelves")
    assert "The Way of Lanterns" in shelves  # "favorites, to-read"
    assert "Paper Orchards" in shelves  # substring match: "maybe-to-read-later"
    assert "Sixty Lighthouses" in shelves  # "read, to-read"
    assert "Brass Meridian" not in shelves  # read
    assert "Night Ferries" not in shelves  # Exclusive Shelf alone does not count
    assert "Quiet Engines" not in shelves  # "To-Read" is case-sensitive
    hardcover = titles("hardcover-statuses")
    assert {"The Salt Archive", "Night Ferries", "Short Row Book"} <= set(hardcover)  # Want to Read, None, missing
    assert not {"Paper Orchards", "Brass Meridian", "Quiet Engines", "Lantern Weather"} & set(hardcover)
    assert titles("goodreads-read-status-wins") == ["Status Only", "Both"]
    assert titles("custom-status-column") == ["The Salt Archive", "Night Ferries", "Short Row Book"]


def test_custom_without_status_keeps_every_row_and_dedupes() -> None:
    assert titles("custom-no-status").count("The Salt Archive") == 2  # second one has different authors
    assert len(titles("custom-no-status")) == 9


def test_duplicates_keep_the_first_row() -> None:
    assert books("storygraph-dedupe") == [
        ("Dune Harvest", "Avery Quill"),
        ("Twin Keys", "Bo Lark, Ann Lee"),
        ("Les Nuits", "Renée Duval"),
        ("Les Nuits", "R. Duval"),
        ("Dune Harvest", "Brin Quill"),
    ]


def test_additional_authors() -> None:
    assert books("goodreads-additional-authors")[:3] == [
        ("Twin Keys", "Ann Lee, Bo Li"),
        ("Triple Locks", "Ann Lee, Bo Li, Cy Moss"),
        ("Single Door", "Ann Lee"),
    ]
    # A non-empty Authors column is used alone; Additional Authors only extends Author.
    assert books("custom-authors-beat-additional") == [
        ("Twin Keys", "Ann Lee"),
        ("Spare Keys", "Ann Lee, Cy Moss"),
        ("Lost Keys", "Ann Lee, Bo Li"),
        ("Found Keys", "Ann Lee"),
        ("Odd Keys", "Dara Venn"),
    ]


def test_titles_and_multiline_cells() -> None:
    assert titles("storygraph-titles-and-authors")[:2] == ["The Way of Lanterns", "Glass Rivers"]
    assert books("goodreads-multiline-cells")[:2] == [("The Long\nWay", "Nadia Ferrow"), ("Moth Song", "Mira Okafor\n")]
    assert by_id()["goodreads-resaved-bom-crlf"]["expected"] == by_id()["goodreads-lf-same-books"]["expected"]
