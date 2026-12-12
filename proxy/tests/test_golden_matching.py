"""The proxy's matching helpers reproduce the source app's golden vectors (tools/golden/vectors, web-contracts §5.3).

`canonical_match_title`, `credited_authors` and `book_match_index` are web-only (Plan 3): no proxy code uses them, so
only their envelope is checked here."""

import json
import re
from pathlib import Path
from typing import Any

import Levenshtein
import pytest
from unidecode import unidecode

from dogear_proxy.matching import is_matching_authors, normalized_authors, normalized_title

VECTORS = Path(__file__).resolve().parents[2] / "tools/golden/vectors"
NAMES = (
    "normalize_title",
    "normalize_authors",
    "unidecode",
    "levenshtein_ratio",
    "is_matching_authors",
    "canonical_match_title",
    "credited_authors",
    "book_match_index",
)
KEBAB = re.compile(r"^[a-z0-9]+(?:-[a-z0-9]+)*$")
FLOAT_TOLERANCE = 1e-9  # web-contracts §5.3


def cases(name: str) -> list[dict[str, Any]]:
    data: list[dict[str, Any]] = json.loads((VECTORS / f"{name}.json").read_text(encoding="utf-8"))["cases"]
    return data


def ids(name: str) -> list[str]:
    return [case["id"] for case in cases(name)]


@pytest.mark.parametrize("name", NAMES)
def test_golden_file_envelope(name: str) -> None:
    data = json.loads((VECTORS / f"{name}.json").read_text(encoding="utf-8"))
    assert set(data) == {"name", "version", "source", "cases"}
    assert data["name"] == name
    assert data["version"] == 1
    assert data["source"]["repo"] == "tbr-deal-finder"
    assert data["source"]["commit"] == "9cedd96"
    # Levenshtein's ratio is computed by rapidfuzz, so its version is part of `is_matching_authors`'s behaviour.
    assert data["source"]["libs"] == {"Unidecode": "1.4.0", "Levenshtein": "0.27.1", "rapidfuzz": "3.13.0"}
    assert isinstance(data["source"]["function"], str)
    assert len(data["cases"]) >= 30
    case_ids = [case["id"] for case in data["cases"]]
    assert len(set(case_ids)) == len(case_ids)
    for case in data["cases"]:
        assert set(case) == {"id", "args", "expected"}
        assert KEBAB.fullmatch(case["id"])
        assert isinstance(case["args"], list)


@pytest.mark.parametrize("case", cases("unidecode"), ids=ids("unidecode"))
def test_golden_unidecode(case: dict[str, Any]) -> None:
    assert unidecode(*case["args"]) == case["expected"]


@pytest.mark.parametrize("case", cases("normalize_title"), ids=ids("normalize_title"))
def test_golden_normalized_title(case: dict[str, Any]) -> None:
    assert normalized_title(*case["args"]) == case["expected"]


@pytest.mark.parametrize("case", cases("normalize_authors"), ids=ids("normalize_authors"))
def test_golden_normalized_authors(case: dict[str, Any]) -> None:
    assert normalized_authors(*case["args"]) == case["expected"]


@pytest.mark.parametrize("case", cases("levenshtein_ratio"), ids=ids("levenshtein_ratio"))
def test_golden_ratio(case: dict[str, Any]) -> None:
    assert Levenshtein.ratio(*case["args"]) == pytest.approx(case["expected"], abs=FLOAT_TOLERANCE)


@pytest.mark.parametrize("case", cases("is_matching_authors"), ids=ids("is_matching_authors"))
def test_golden_is_matching_authors(case: dict[str, Any]) -> None:
    assert is_matching_authors(*case["args"]) is case["expected"]
