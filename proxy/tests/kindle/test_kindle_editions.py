"""The edition-language helpers (dogear_proxy/editions.py) used by every search that matches on title: markers in
titles, and language fields where a retailer sends one."""

import pytest

from dogear_proxy.editions import (
    STORE_LANGUAGE,
    edition_language,
    edition_rank,
    edition_rank_with_language,
    language_code,
)


@pytest.mark.parametrize(
    ("title", "language"),
    [
        ("Dune", None),
        ("Dune: Der Wüstenplanet", None),  # an unmarked subtitle in another language can't be detected
        ("Dune (Kindle Edition)", None),
        ("Dune (40th Anniversary Edition)", None),
        ("Frankenstein (Illustrated)", None),
        ("Dune (Dune Chronicles, Book 1)", None),
        ("Dune [Unabridged]", None),
        ("Pride and Prejudice (Edizione Italiana)", "it"),
        ("Dune (Edizione speciale)", "it"),
        ("Dune (Spanish Edition)", "es"),
        ("Dune (Edición española)", "es"),
        ("Dune (Edición en inglés)", "en"),
        ("Dune (German Edition)", "de"),
        ("Dune (Deutsche Ausgabe)", "de"),
        ("Dune (Édition française)", "fr"),
        ("Dune (Edition francaise)", "fr"),
        ("Dune (English Edition)", "en"),
        ("Dune [Portuguese Edition]", "pt"),
        ("Dune (Nederlandse editie)", "nl"),
        ("デューン（日本語版）", "ja"),
        ("Dune (英語版)", "en"),
        ("Dune (Spanish Translation)", "es"),
    ],
)
def test_edition_language(title: str, language: str | None) -> None:
    assert edition_language(title) == language


@pytest.mark.parametrize(
    ("title", "locale", "rank"),
    [
        ("Dune", "us", 0),
        ("Dune (English Edition)", "us", 1),
        ("Dune (Spanish Edition)", "us", None),
        ("Dune (Edizione Italiana)", "uk", None),
        ("Dune (Edizione Italiana)", "it", 1),
        ("Dune (English Edition)", "it", 2),
        ("Dune (Spanish Edition)", "it", None),
        ("Dune (Édition française)", "fr", 1),
        ("Dune (German Edition)", "de", 1),
        ("Dune (French Edition)", "ca", None),
        ("デューン（日本語版）", "jp", 1),
    ],
)
def test_edition_rank(title: str, locale: str, rank: int | None) -> None:
    assert edition_rank(title, STORE_LANGUAGE[locale]) == rank  # type: ignore[index]


@pytest.mark.parametrize(
    ("value", "code"),
    [
        (None, None),
        ("", None),
        ("  ", None),
        (42, None),
        ("en", "en"),
        ("EN", "en"),
        ("en-US", "en"),
        ("pt_BR", "pt"),
        ("nl", "nl"),
        ("eng", "en"),
        ("ger", "de"),
        ("deu", "de"),
        ("english", "en"),
        ("English", "en"),
        ("german", "de"),
        ("spanish", "es"),
        ("Deutsch", "de"),
        ("japanese", "ja"),
        ("hindi", "hindi"),  # an unrecognized name is still some language: it comes back as itself
        ("mandarin_chinese", "mandarin_chinese"),
    ],
)
def test_language_code(value: object, code: str | None) -> None:
    assert language_code(value) == code


@pytest.mark.parametrize(
    ("language", "title", "locale", "rank"),
    [
        (None, "Dune", "us", 0),  # no field: the marker alone decides
        (None, "Dune (Spanish Edition)", "us", None),
        ("en", "Dune", "us", 0),
        ("english", "Dune (English Edition)", "us", 1),
        ("nl", "Dune", "us", None),
        ("portuguese", "Dune", "us", None),
        ("hindi", "Dune", "uk", None),
        ("en", "Dune (Spanish Edition)", "us", None),  # the marker still excludes
        ("de", "Dune", "de", 0),
        ("german", "Dune (Deutsche Ausgabe)", "de", 1),
        ("en", "Dune", "de", 2),  # English on a German store ranks after German editions
        ("it", "Dune", "de", None),
        ("ja", "デューン", "jp", 0),
    ],
)
def test_edition_rank_with_language(language: object, title: str, locale: str, rank: int | None) -> None:
    assert edition_rank_with_language(language, title, STORE_LANGUAGE[locale]) == rank  # type: ignore[index]
