"""Generate the title/author matching golden vectors from the source app (web-contracts §5.3).

Run ONLY in the source app's venv, from the repo root:
    /Users/will/workspace/tbr-deal-finder/.venv/bin/python -I tools/golden/matching.py

Writes, under tools/golden/vectors/: normalize_title, normalize_authors, unidecode, levenshtein_ratio,
is_matching_authors, canonical_match_title, credited_authors and book_match_index. Every input is synthetic (made-up
names and titles). Imports nothing from the proxy.
"""

import sys
from datetime import datetime
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parent))  # -I leaves the script's directory off sys.path

import Levenshtein  # noqa: E402
from tbr_deal_finder import book, book_match  # noqa: E402
from unidecode import unidecode  # noqa: E402
from vectorfile import write_vectors  # noqa: E402

LIBS = ("Unidecode", "Levenshtein", "rapidfuzz")  # Levenshtein computes its ratio with rapidfuzz

TITLES: list[tuple[str, str]] = [
    ("plain", "Dune Harvest"),
    ("colon-subtitle", "Glass Rivers: A Novel"),
    ("paren-series", "The Way of Lanterns (The Ember Cycle, #1)"),
    ("paren-only", "(Untitled)"),
    ("leading-colon", ": A Novel"),
    ("leading-trailing-spaces", "  The Quiet Orchard  "),
    ("spaces-only", "   "),
    ("empty", ""),
    ("colon-then-paren", "Glass Rivers: Book One (Deluxe Edition)"),
    ("paren-then-colon", "Glass Rivers (Book One): Deluxe"),
    ("multiple-colons", "Part: Two: Three"),
    ("accented-latin", "Les Misérables d'Été"),
    ("o-slash", "Søren's Ørchard"),
    ("eszett", "Die Straße der Fische"),
    ("l-stroke", "Łódź Nights"),
    ("cyrillic", "Тихий сад: Том 1"),
    ("greek", "Η Οδύσσεια του Νικόλα"),
    ("cjk-japanese", "海辺の図書館"),
    ("cjk-fullwidth-colon", "三つの星：第一部"),
    ("arabic", "ألف نجمة ونجمة"),
    ("emoji", "Cats 🐈 in Space"),
    ("ligature-ae", "Encyclopædia of Æther"),
    ("ligature-fi", "The ﬁnal Oﬃce"),
    ("curly-quotes", "The “Last” Wizard’s Tale"),
    ("numerals-1984", "1984"),
    ("numerals-100-years", "100 Years of Rain"),
    ("number-words", "One Hundred Years of Rain"),
    ("seven-digit", "Room 1234567"),
    ("eight-digit", "The 12345678 Problem"),
    ("leading-zeros", "Agent 007 Returns"),
    ("leading-zeros-seven-digit", "File 0001234"),
    ("zero", "0 Degrees North"),
    ("million", "1000000 Stars"),
    ("stop-words", "The Cat and a Hat an Owl"),
    ("article-only", "The"),
    ("hyphenated-number", "Twenty-Two Doors"),
    ("punctuation", "What?! Really... Yes!"),
    ("tab-newline", "Line\tOne\nTwo"),
    ("jr-in-title", "Junior Jr. Detective"),
    ("ampersand", "Salt & Pepper"),
]

AUTHORS: list[tuple[str, str | list[str]]] = [
    ("single", "Avery Quill"),
    ("two-comma", "Avery Quill, Borin Tash"),
    ("unsorted", "Zed Marlow, Ada Finch"),
    ("list-input", ["Zed Marlow", "Ada Finch"]),
    ("empty-string", ""),
    ("empty-list", []),
    ("list-with-empty", ["", "Ada Finch"]),
    ("initials-dotted", "J.R.R. Tallow"),
    ("initials-spaced", "J. R. R. Tallow"),
    ("jr-suffix", "Marcus Vane Jr."),
    ("jr-comma", "Marcus Vane, Jr."),
    ("translator-dash", "Ilse Borne - translator"),
    ("translator-paren", "Ilse Borne (Translator)"),
    ("narrator-paren", "Avery Quill, Kit Sorrel (Narrator)"),
    ("narrated-by-list", ["Avery Quill", "Kit Sorrel - narrated by"]),
    ("role-only-entry", "Avery Quill, translator"),
    ("en-dash-editor", "Ilse Borne – editor"),
    ("bracket-illustrator", "Pip Arden [illustrator]"),
    ("foreword", "Mina Cole (Foreword)"),
    ("imprint-publishing", "Crystal Fern Publishing"),
    ("imprint-audio", "Avery Quill, Northlight Audio"),
    ("imprint-only-list", ["Bramble Studios"]),
    ("press-and-person", ["Owl Press", "Mina Cole"]),
    ("accented", "Renée Ørsted"),
    ("eszett-umlaut", "Jürgen Straß"),
    ("l-stroke", "Łukasz Wrona"),
    ("cyrillic", "Фёдор Плотников"),
    ("greek", "Νίκος Αλεξίου"),
    ("cjk", "山田 花子"),
    ("arabic", "ليلى حداد"),
    ("emoji", "Avery 🌟 Quill"),
    ("ligature", "Æsa Fjörd"),
    ("curly-apostrophe", "Liam O’Rourke"),
    ("hyphenated", "Anne-Marie Lark"),
    ("spaces-around", "  Avery Quill  ,  Borin Tash  "),
    ("numbers", "Agent 47"),
    ("trailing-comma", "Avery Quill,"),
    ("three-authors", "Cy Dorn, Bea Ash, Al Ruse"),
]

TEXTS: list[tuple[str, str]] = [
    ("empty", ""),
    ("ascii", "Plain ASCII text 123"),
    ("acute", "é"),
    ("accented-word", "Renée Ørsted"),
    ("eszett", "Straße"),
    ("l-stroke", "Łódź"),
    ("o-slash", "Søren"),
    ("cedilla", "Façade"),
    ("tilde", "São Paulo"),
    ("cyrillic", "Фёдор Плотников"),
    ("greek", "Νίκος Αλεξίου"),
    ("japanese-kanji", "山田 花子"),
    ("japanese-kana", "カフェ"),
    ("chinese", "三つの星"),
    ("korean", "한국어"),
    ("arabic", "ليلى حداد"),
    ("hebrew", "שלום"),
    ("devanagari", "नमस्ते"),
    ("thai", "สวัสดี"),
    ("emoji", "🐈🌟"),
    ("ligature-ae", "Æther æon"),
    ("ligature-fi", "ﬁ ﬂ ﬃ"),
    ("ligature-oe", "Œuvre"),
    ("curly-quotes", "“Last” Wizard’s"),
    ("dashes", "a–b—c"),
    ("ellipsis", "Wait…"),
    ("nbsp", "a b"),
    ("fullwidth", "ＡＢＣ１２３"),
    ("fullwidth-colon", "："),
    ("roman-numeral", "Ⅻ"),
    ("superscript", "x²"),
    ("vulgar-half", "½"),
    ("currency", "€£¥₹"),
    ("combining-mark", "é"),
    ("vietnamese", "Tiếng Việt"),
    ("icelandic", "Þór Ðuríð"),
]

RATIO_PAIRS: list[tuple[str, str, str]] = [
    ("identical", "averyquill", "averyquill"),
    ("both-empty", "", ""),
    ("one-empty", "", "a"),
    ("disjoint", "abc", "xyz"),
    ("exact-threshold", "abcde", "abcdf"),
    ("threshold-long", "abcdefghij", "abcdefghxy"),
    ("just-below-threshold", "abcdefghi", "abcdefgxy"),
    ("just-above-threshold", "abcdefghijk", "abcdefghixy"),
    ("below-short", "abcd", "abce"),
    ("one-insert", "averyquill", "averyquil"),
    ("transposition", "averyquill", "avreyquill"),
    ("case-differs", "Avery", "avery"),
    ("initials-vs-full", "jrrtallow", "jtallow"),
    ("jr-suffix", "marcusvanejr", "marcusvane"),
    ("reversed-names", "quillavery", "averyquill"),
    ("prefix", "ab", "abcdef"),
    ("single-chars-same", "a", "a"),
    ("single-chars-differ", "a", "b"),
    ("digits", "agent47", "agent48"),
    ("unicode-equal", "renée", "renée"),
    ("unicode-vs-ascii", "renée", "renee"),
    ("cjk", "山田花子", "山田太郎"),
    ("repeated", "aaaa", "aaab"),
    ("long-similar", "bramblestudiosandfriends", "bramblestudiosandfriend"),
    ("long-different", "crystalfernpublishing", "northlightaudio"),
    ("space-differs", "avery quill", "averyquill"),
    ("three-vs-four", "abc", "abcd"),
    ("seven-vs-ten", "abcdefg", "abcdefghij"),
    ("four-vs-five", "abcd", "abcde"),
    ("eight-vs-ten", "abcdefgh", "abcdefghij"),
    ("nine-vs-ten", "abcdefghi", "abcdefghij"),
    ("annmarie", "annemarielark", "annmarielark"),
]

AUTHOR_LIST_PAIRS: list[tuple[str, list[str], list[str]]] = [
    ("exact", ["averyquill"], ["averyquill"]),
    ("both-empty", [], []),
    ("first-empty", [], ["averyquill"]),
    ("second-empty", ["averyquill"], []),
    ("empty-strings", [""], [""]),
    ("empty-vs-name", [""], ["averyquill"]),
    ("exact-threshold", ["abcde"], ["abcdf"]),
    ("just-below-threshold", ["abcdefghi"], ["abcdefgxy"]),
    ("just-above-threshold", ["abcdefghijk"], ["abcdefghixy"]),
    ("one-letter-off", ["averyquill"], ["averyquil"]),
    ("different", ["averyquill"], ["borintash"]),
    ("any-of-many", ["borintash", "averyquill"], ["zedmarlow", "averyquill"]),
    ("second-matches-first", ["zedmarlow", "adafinch"], ["adafinch"]),
    ("none-of-many", ["zedmarlow", "adafinch"], ["borintash", "kitsorrel"]),
    ("initials-vs-full", ["jrrtallow"], ["jtallow"]),
    ("spaced-initials", ["jrrtallow"], ["jrrtallow"]),
    ("jr-suffix", ["marcusvanejr"], ["marcusvane"]),
    ("reversed-names", ["quillavery"], ["averyquill"]),
    ("narrator-added", ["averyquill", "kitsorrelnarrator"], ["averyquill"]),
    ("translator-role", ["ilsebornetranslator"], ["ilseborne"]),
    ("imprint-vs-person", ["crystalfernpublishing"], ["crystalfern"]),
    ("case-sensitive", ["AveryQuill"], ["averyquill"]),
    ("digits", ["agent47"], ["agent48"]),
    ("short-names", ["al"], ["ai"]),
    ("annmarie", ["annemarielark"], ["annmarielark"]),
    ("symmetric-a", ["abcdefgh"], ["abcdefghij"]),
    ("symmetric-b", ["abcdefghij"], ["abcdefgh"]),
    ("seven-vs-ten", ["abcdefg"], ["abcdefghij"]),
    ("three-authors-one-match", ["cydorn", "beaash", "alruse"], ["alruse"]),
    ("unicode-left-as-is", ["renée"], ["renee"]),
    ("cjk-unchanged", ["山田花子"], ["山田花子"]),
]


def _book(title: str, authors: str) -> book.Book:
    return book.Book(retailer="Golden", title=title, authors=authors, timepoint=datetime(2026, 1, 1), format="E-Book")


def _q(title: str, authors: str) -> dict[str, str]:
    return {"title": title, "authors": authors}


INDEX_CASES: list[tuple[str, list[dict[str, str]], dict[str, str]]] = [
    ("exact", [_q("Glass Rivers", "Avery Quill")], _q("Glass Rivers", "Avery Quill")),
    ("empty-index", [], _q("Glass Rivers", "Avery Quill")),
    ("subtitle-dropped", [_q("Glass Rivers: A Novel", "Avery Quill")], _q("Glass Rivers", "Avery Quill")),
    ("series-paren-dropped", [_q("Glass Rivers (Ember Cycle, #1)", "Avery Quill")], _q("Glass Rivers", "Avery Quill")),
    ("case-differs", [_q("glass rivers", "Avery Quill")], _q("Glass Rivers", "Avery Quill")),
    ("leading-article", [_q("The Glass Rivers", "Avery Quill")], _q("Glass Rivers", "Avery Quill")),
    ("digit-vs-word", [_q("One Hundred Years of Rain", "Ada Finch")], _q("100 Years of Rain", "Ada Finch")),
    ("accents", [_q("Les Misérables d'Été", "Renée Ørsted")], _q("Les Miserables d'Ete", "Renee Orsted")),
    ("punctuation", [_q("What?! Really... Yes!", "Avery Quill")], _q("What Really Yes", "Avery Quill")),
    ("author-typo", [_q("Glass Rivers", "Avery Quil")], _q("Glass Rivers", "Avery Quill")),
    ("author-different", [_q("Glass Rivers", "Borin Tash")], _q("Glass Rivers", "Avery Quill")),
    ("title-different", [_q("Iron Rivers", "Avery Quill")], _q("Glass Rivers", "Avery Quill")),
    ("translator-credit", [_q("Glass Rivers", "Avery Quill, Ilse Borne - translator")], _q("Glass Rivers", "Avery Quill")),
    ("narrator-credit", [_q("Glass Rivers", "Avery Quill, Kit Sorrel (Narrator)")], _q("Glass Rivers", "Kit Sorrel")),
    ("imprint-credit", [_q("Glass Rivers", "Northlight Audio, Avery Quill")], _q("Glass Rivers", "Avery Quill")),
    ("imprint-only", [_q("Glass Rivers", "Bramble Studios")], _q("Glass Rivers", "Bramble Studios")),
    ("initials-spacing", [_q("Lantern Song", "J.R.R. Tallow")], _q("Lantern Song", "J. R. R. Tallow")),
    ("jr-suffix", [_q("Lantern Song", "Marcus Vane Jr.")], _q("Lantern Song", "Marcus Vane")),
    ("co-author-order", [_q("Lantern Song", "Zed Marlow, Ada Finch")], _q("Lantern Song", "Ada Finch, Zed Marlow")),
    ("one-co-author", [_q("Lantern Song", "Zed Marlow, Ada Finch")], _q("Lantern Song", "Ada Finch")),
    (
        "several-matches-ascending",
        [_q("Glass Rivers", "Avery Quill"), _q("Iron Rivers", "Avery Quill"), _q("Glass Rivers: Deluxe", "Avery Quill")],
        _q("Glass Rivers", "Avery Quill"),
    ),
    (
        "duplicates-in-index",
        [_q("Glass Rivers", "Avery Quill"), _q("Glass Rivers", "Avery Quill")],
        _q("Glass Rivers", "Avery Quill"),
    ),
    (
        "exact-then-loose-order",
        [_q("The Glass Rivers", "Avery Quill"), _q("Glass Rivers", "Avery Quill")],
        _q("Glass Rivers", "Avery Quill"),
    ),
    ("empty-query-authors", [_q("Glass Rivers", "")], _q("Glass Rivers", "")),
    ("empty-index-authors", [_q("Glass Rivers", "")], _q("Glass Rivers", "Avery Quill")),
    ("empty-title", [_q("", "Avery Quill")], _q("", "Avery Quill")),
    ("paren-only-title", [_q("(Untitled)", "Avery Quill")], _q(": A Novel", "Avery Quill")),
    ("cjk", [_q("海辺の図書館", "山田 花子")], _q("海辺の図書館", "山田 花子")),
    ("cjk-different", [_q("海辺の図書館", "山田 花子")], _q("山の図書館", "山田 花子")),
    ("cyrillic", [_q("Тихий сад", "Фёдор Плотников")], _q("Tikhii sad", "Fedor Plotnikov")),
    ("seven-digit-number", [_q("Room 1234567", "Avery Quill")], _q("Room 1234567", "Avery Quill")),
    ("leading-zeros", [_q("Agent 007 Returns", "Avery Quill")], _q("Agent 7 Returns", "Avery Quill")),
    ("eight-digit-number", [_q("The 12345678 Problem", "Avery Quill")], _q("12345678 Problem", "Avery Quill")),
    ("stop-words", [_q("The Cat and a Hat", "Avery Quill")], _q("Cat Hat", "Avery Quill")),
    ("ligature", [_q("Encyclopædia of Æther", "Æsa Fjörd")], _q("Encyclopaedia of AEther", "AEsa Fjord")),
    ("curly-quotes", [_q("The Tinker’s Lantern", "Liam O’Rourke")], _q("The Tinker's Lantern", "Liam O'Rourke")),
]


def _cases(pairs: list[tuple[str, Any]], fn: Any) -> list[dict[str, Any]]:
    return [{"id": cid, "args": [value], "expected": fn(value)} for cid, value in pairs]


def _index_matches(books: list[dict[str, str]], query: dict[str, str]) -> list[int]:
    indexed = [_book(b["title"], b["authors"]) for b in books]
    found = {id(m) for m in book_match.BookMatchIndex(indexed).matches(_book(query["title"], query["authors"]))}
    return [i for i, b in enumerate(indexed) if id(b) in found]


def main() -> None:
    written = [
        write_vectors("normalize_title", "tbr_deal_finder.book.get_normalized_title",
                      _cases(TITLES, book.get_normalized_title), LIBS),
        write_vectors("normalize_authors", "tbr_deal_finder.book.get_normalized_authors",
                      _cases(AUTHORS, book.get_normalized_authors), LIBS),
        write_vectors("unidecode", "unidecode.unidecode", _cases(TEXTS, unidecode), LIBS),
        write_vectors(
            "levenshtein_ratio",
            "Levenshtein.ratio",
            [{"id": cid, "args": [a, b], "expected": Levenshtein.ratio(a, b)} for cid, a, b in RATIO_PAIRS],
            LIBS,
        ),
        write_vectors(
            "is_matching_authors",
            "tbr_deal_finder.book.is_matching_authors",
            [{"id": cid, "args": [a, b], "expected": book.is_matching_authors(a, b)} for cid, a, b in AUTHOR_LIST_PAIRS],
            LIBS,
        ),
        write_vectors("canonical_match_title", "tbr_deal_finder.book_match.canonical_match_title",
                      _cases(TITLES, book_match.canonical_match_title), LIBS),
        write_vectors("credited_authors", "tbr_deal_finder.book_match.credited_authors",
                      _cases(AUTHORS, book_match.credited_authors), LIBS),
        write_vectors(
            "book_match_index",
            "tbr_deal_finder.book_match.BookMatchIndex.matches",
            [{"id": cid, "args": [books, q], "expected": _index_matches(books, q)} for cid, books, q in INDEX_CASES],
            LIBS,
        ),
    ]
    for path in written:
        print(f"wrote {path}")


if __name__ == "__main__":
    main()
