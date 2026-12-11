"""Retailer clients. Shared here: one fetched library page, and ISBN cleanup."""

import re
from dataclasses import dataclass

from dogear_proxy.schemas import LibraryItem

_FLOAT_SUFFIX = re.compile(r"\.0+$")


@dataclass(frozen=True)
class LibraryPage[P: (int, str)]:
    """One fetched library page. `next` is where the following page starts (a page number or an upstream token);
    `more` says whether there is one. `total` is the library's item count, when the retailer reports it."""

    items: list[LibraryItem]
    next: P
    more: bool
    total: int | None = None


def digits_only(value: object) -> str | None:
    """An ISBN as a digits-only string, or None. Numbers (Libro.fm sends JSON numbers) and float strings such as
    `'9780000000002.0'` (the source app's DB round-trip, librofm.py:200) keep their integer part."""
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, float):
        return str(int(value)) if value.is_integer() else None
    text = _FLOAT_SUFFIX.sub("", str(value).strip())
    digits = re.sub(r"\D", "", text)
    return digits or None
