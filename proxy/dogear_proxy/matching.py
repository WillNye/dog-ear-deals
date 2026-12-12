"""Title and author matching, ported from the source app (`book.py:329-354`). Golden vectors in tools/golden/vectors
pin the behaviour; the site (Plan 3) implements the same functions in TypeScript."""

import re
from collections.abc import Sequence

from Levenshtein import ratio
from unidecode import unidecode

from dogear_proxy.contracts import BookQuery

_AUTHOR_RE = re.compile(r"[^a-zA-Z0-9]")
AUTHOR_MATCH_CUTOFF = 0.8


def normalized_title(title: str) -> str:
    """`get_normalized_title`: the title before the first `:` and then the first `(`, stripped. Case is kept."""
    return title.split(":")[0].split("(")[0].strip()


def normalized_authors(authors: str | Sequence[str]) -> list[str]:
    """`get_normalized_authors`: split on `,` (if a string), transliterate, keep only ASCII letters and digits,
    lowercase, sorted."""
    parts = authors.split(",") if isinstance(authors, str) else list(authors)
    return sorted(_AUTHOR_RE.sub("", unidecode(author)).lower() for author in parts)


def is_matching_authors(a1: Sequence[str], a2: Sequence[str]) -> bool:
    """`is_matching_authors`: any pair of normalized authors at least 80% similar (Levenshtein ratio with cutoff;
    a ratio of exactly 0.8 can fall below the cutoff, as in the source)."""
    return any(any(ratio(x, y, score_cutoff=AUTHOR_MATCH_CUTOFF) for y in a2) for x in a1)


def searchable_title(title: str) -> str | None:
    """The normalized title to search with, or None when it is empty (such as `(Untitled)` or `: A Novel`): an empty
    search could match everything, so the outcome is `no_match` without a request."""
    return normalized_title(title) or None


def matches(query: BookQuery, title: str, authors: str | Sequence[str]) -> bool:
    """A search result is the queried book: equal normalized titles (case-sensitive) and matching authors."""
    if normalized_title(query.title) != normalized_title(title):
        return False
    return is_matching_authors(normalized_authors(query.authors), normalized_authors(authors))
