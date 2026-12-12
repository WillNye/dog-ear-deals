"""Money on the wire: integer minor units of the currency the retailer charged, plus its ISO 4217 code (spec §6.2,
§6.7). JPY has 0 decimals; every other supported currency has 2.

Price text from the source app's US-only scrapers is parsed here for every region: an unparseable price raises
`ValueError` and must become a `skip`/`no_offer` outcome, never a $0 "100% off" deal."""

import re
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation

from dogear_proxy.schemas import Locale

REGION_CURRENCY: dict[Locale, str] = {
    "us": "USD",
    "ca": "CAD",
    "uk": "GBP",
    "au": "AUD",
    "fr": "EUR",
    "de": "EUR",
    "it": "EUR",
    "es": "EUR",
    "jp": "JPY",
    "in": "INR",
    "br": "BRL",
}

_ZERO_DECIMAL = frozenset({"JPY"})
# Longest first, so "CA$" wins over "A$" and "US$" over a bare "$" (which names no currency).
_SYMBOLS: tuple[tuple[str, str], ...] = (
    ("US$", "USD"),
    ("CA$", "CAD"),
    ("AU$", "AUD"),
    ("NZ$", "NZD"),
    ("C$", "CAD"),
    ("A$", "AUD"),
    ("R$", "BRL"),
    ("£", "GBP"),
    ("€", "EUR"),
    ("¥", "JPY"),
    ("￥", "JPY"),
    ("₹", "INR"),
)
_CODE = re.compile(r"(?<![A-Za-z])(USD|GBP|CAD|AUD|NZD|JPY|INR|BRL|EUR)(?![A-Za-z])")
_ISO = re.compile(r"^[A-Z]{3}$")
# A leading "." is decimal only when no letter or dot comes before it: "Rs.499" (spaces are dropped first) is 499.
_NUMBER = re.compile(r"[0-9][0-9.,]*|(?<![A-Za-z.])\.[0-9]+")
_MINUS = frozenset("-\u2010\u2011\u2012\u2013\u2014\u2212\ufe63")
# What may sit between a minus and the amount and still leave the price negative ("-$3", "-USD3", "-Rs.3").
_MARKERS = re.compile(r"US\$|CA\$|AU\$|NZ\$|C\$|A\$|R\$|Rs|[$£€¥￥₹]|USD|GBP|CAD|AUD|NZD|JPY|INR|BRL|EUR|[.:]")
# Full-width ASCII (U+FF01-U+FF5E) and the ideographic space, as ASCII. Not NFKC, which also turns superscript,
# subscript and circled digits into plain ones ("$9⁹⁹" would read 999).
_FULL_WIDTH = {code: code - 0xFEE0 for code in range(0xFF01, 0xFF5F)} | {0x3000: 0x20}
_TWO_DECIMALS = re.compile(r",\d{2}$")


def minor_exponent(currency: str) -> int:
    return 0 if currency in _ZERO_DECIMAL else 2


def to_minor(amount: Decimal | float | str, currency: str) -> int:
    """`amount` (in major units) as an integer of minor units, rounded half up. Floats go through `str()`, so
    `14.99` is 1499 and not 1498. Negative, NaN, infinite or non-numeric amounts raise `ValueError`."""
    if isinstance(amount, bool):
        raise ValueError("not an amount")  # noqa: TRY004 -- callers treat every bad amount alike
    try:
        value = Decimal(str(amount)) if isinstance(amount, float) else Decimal(amount)
    except (InvalidOperation, ValueError, TypeError):
        raise ValueError("not an amount") from None
    if not value.is_finite() or value < 0:
        raise ValueError("not a non-negative amount")
    exponent = minor_exponent(currency)
    minor = (value * (10**exponent)).quantize(Decimal(1), rounding=ROUND_HALF_UP)
    return int(minor)


def parse_price_text(text: str) -> tuple[Decimal, str | None]:
    """The amount in a displayed price and the currency the text names (None for a bare `$` or no marker).

    Spaces and non-breaking spaces are ignored. If both `,` and `.` appear, the later one is the decimal separator.
    A lone `,` followed by exactly two digits at the end is decimal; otherwise `,` groups thousands. A leading `.`
    is decimal (`$.99` is 0.99) unless a letter or dot precedes it (`Rs. 499` is 499). Full-width digits and
    separators (`￥１，５００`) count as ASCII ones. Text without digits (such as "Free"), with any other non-ASCII
    digit or number character (superscripts, circled digits, fractions, other scripts), or with a minus sign before
    the amount raises `ValueError`: a misread price must never become a deal. A minus counts when only currency
    markers come between it and the amount (`-$3`, `$-3`); a hyphen inside a word (`Pre-order: $9.99`) does not."""
    compact = re.sub(r"\s", "", text.translate(_FULL_WIDTH))  # \s also matches non-breaking spaces
    if any(not c.isascii() and (c.isnumeric() or c == "\u2044") for c in compact):  # U+2044: the slash in "1⁄2"
        raise ValueError("non-ASCII digits in the price text")
    currency = next((code for symbol, code in _SYMBOLS if symbol in compact), None)
    if currency is None:
        found = _CODE.search(compact)
        currency = found.group(1) if found else None
    number = _NUMBER.search(compact)
    if number is None:
        raise ValueError("no amount in the price text")
    before = compact[: number.start()]
    last_minus = max((i for i, c in enumerate(before) if c in _MINUS), default=None)
    if last_minus is not None and not _MARKERS.sub("", before[last_minus + 1 :]):
        raise ValueError("a negative price")
    digits = number.group(0).rstrip(".,")
    if "," in digits and "." in digits:
        decimal_sep = "," if digits.rfind(",") > digits.rfind(".") else "."
        group_sep = "." if decimal_sep == "," else ","
        digits = digits.replace(group_sep, "").replace(decimal_sep, ".")
    elif "," in digits:
        digits = (
            digits.replace(",", ".")
            if digits.count(",") == 1 and _TWO_DECIMALS.search(digits)
            else digits.replace(",", "")
        )
    elif digits.count(".") > 1:  # "1.234.567": dots group thousands
        digits = digits.replace(".", "")
    try:
        amount = Decimal(digits)
    except InvalidOperation:
        raise ValueError("no amount in the price text") from None
    return amount, currency


def resolve_currency(api_code: object, symbol_code: str | None, fallback: str) -> str:
    """The currency of a price: an API-supplied ISO code wins, then the code named by the price text, then the
    region's currency."""
    if isinstance(api_code, str) and _ISO.fullmatch(api_code):
        return api_code
    if symbol_code is not None:
        return symbol_code
    return fallback
