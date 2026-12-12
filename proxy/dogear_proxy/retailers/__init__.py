"""Retailer clients. Shared here: one fetched page of a library or wishlist, ISBN cleanup and conversion, and giving up
on a batch."""

import re
from collections.abc import Awaitable, Callable, Sequence
from dataclasses import dataclass

from dogear_proxy.contracts import OutcomeReason
from dogear_proxy.schemas import CamelModel
from dogear_proxy.stream import StreamLine, WarningLine

_FLOAT_SUFFIX = re.compile(r"\.0+$")


@dataclass(frozen=True)
class LibraryPage[P: (int, str)]:
    """One fetched library (or wishlist) page. `next` is where the following page starts (a page number or an
    upstream token); `more` says whether there is one. `total` is the list's item count, when the retailer reports
    it."""

    items: Sequence[CamelModel]
    next: P
    more: bool
    total: int | None = None


def digits_only(value: object) -> str | None:
    """An ISBN as a string of digits (an ISBN-10 keeps its trailing check character `X`, uppercased), or None.
    Numbers (Libro.fm sends JSON numbers) and float strings such as `'9780000000002.0'` (the source app's DB
    round-trip, librofm.py:200) keep their integer part; separators such as hyphens are dropped."""
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, float):
        return str(int(value)) if value.is_integer() else None
    text = _FLOAT_SUFFIX.sub("", str(value).strip()).upper()
    digits = re.sub(r"\D", "", text)
    if not digits:
        return None
    return f"{digits}X" if re.search(r"\dX$", re.sub(r"[^0-9X]", "", text)) else digits


def isbn13(isbn: str) -> str:
    """An ISBN-10 (digits, check character `0-9` or `X`) as its 978-prefixed ISBN-13; an ISBN-13 unchanged."""
    if len(isbn) != 10:
        return isbn
    body = "978" + isbn[:9]
    total = sum(int(digit) * (3 if index % 2 else 1) for index, digit in enumerate(body))
    return body + str(-total % 10)


class GiveUp:
    """Shared by a batch's units: once one trips it (say, throttling that outlasted the backoff), the rest skip with
    the same `reason`. The first trip emits one `warning`; later trips do nothing."""

    def __init__(self, emit: Callable[[StreamLine], Awaitable[None]]) -> None:
        self._emit = emit
        self.reason: OutcomeReason | None = None

    async def trip(self, reason: OutcomeReason, warning_code: str, message: str) -> None:
        """`message` goes to the client: fixed text, never input or upstream values."""
        if self.reason is not None:
            return
        self.reason = reason
        await self._emit(WarningLine(code=warning_code, message=message))
