"""Sanitize recorded retailer responses in memory before they are written as fixtures, and scan text for leaks.

The repo is public: when in doubt, redact. Replacements are stable within one `Sanitizer` (the same original value
gets the same sample), so cross-references inside a page stay consistent. Pagination fields keep their values unless
they look like secrets.

Library and wishlist recordings are the account's own lists (`ACCOUNT_KINDS`): with `account=True` every timestamp in
them becomes a synthetic one, since when a book was bought, added or finished is account history."""

import functools
import json
import re
from collections.abc import Iterable, Iterator
from pathlib import Path
from typing import Any

# Sample ASINs are `B0TEST0001`, `B0TEST0002`, ...: ten characters, the real ASIN shape, so they pass `contracts.Asin`.
# Values under these keys are personal or identify a book: replaced by "Sample <Key> <n>".
PERSONAL_KEY = re.compile(
    r"title|subtitle|name|author|narrator|email|user|customer|contributor|publisher|description|summary|synopsis"
    r"|review|copyright|imprint|slug|series|blurb|tagline|editor|translator|keyword|^org$|organization",
    re.IGNORECASE,
)
# Values under these keys are secrets whatever their shape: replaced by "REDACTED".
SECRET_KEY = re.compile(r"password|passwd|secret|cookie|signature|credential|private", re.IGNORECASE)
WHITESPACE = re.compile(r"\s")
# Numbers under these keys can fingerprint a book (runtime, file size, ...): replaced by stable fakes.
FINGERPRINT_KEY = re.compile(
    r"duration|runtime|length|size|bytes|track_count|parts_count|page_count|rating|offset|position|progress",
    re.IGNORECASE,
)
# Dates under these keys can fingerprint a book: the date part becomes 2000-01-01, the format stays.
BOOK_DATE_KEY = re.compile(r"publication|publish|release|issue_date|on_sale", re.IGNORECASE)
DATE = re.compile(r"\d{4}-\d{2}-\d{2}")
ISO_DATE = re.compile(r"^\d{4}-\d{2}-\d{2}([T ][\d:.]+(Z|[+-]\d{2}:?\d{2})?)?$")
# Values under these ancestors are catalog enums (codec names, ...), not personal data.
SAFE_ANCESTOR = re.compile(r"codec", re.IGNORECASE)
# Key words (camelCase / snake_case parts) that mark an identifier.
ID_WORDS = frozenset(
    {"id", "ids", "uuid", "guid", "serial", "sku", "order", "purchase", "account", "device", "session", "request"}
)
URL_WORDS = frozenset({"url", "uri", "href", "link", "path"})
COVER_WORDS = re.compile(r"cover|image|thumbnail|artwork|picture", re.IGNORECASE)
COVER_HOSTS = frozenset(
    {
        "m.media-amazon.com",
        "images-na.ssl-images-amazon.com",
        "covers.libro.fm",
        "cdn.kobo.com",
        "kbimages1-a.akamaihd.net",
    }
)
PAGINATION_KEYS = frozenset(
    {
        "paginationtoken",
        "nexttoken",
        "next_token",
        "nextpagetoken",
        "cursor",
        "synctoken",
        "page",
        "pagesize",
        "page_size",
        "pageindex",
        "total_results",
        "total_pages",
        "totalcount",
        "totalpagecount",
    }
)

ASIN = re.compile(r"^B0[0-9A-Z]{8}$")
ISBN = re.compile(r"^97[89]\d{10}$")
UUID = re.compile(r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$")
TOKEN_PATTERNS: dict[str, re.Pattern[str]] = {
    "jwt": re.compile(r"(?<![\w-])ey[\w-]+\.[\w-]+\."),
    # Labeled placeholders such as "Atna|FAKE-ACCESS-TOKEN" in hand-written fixtures are not tokens.
    "amazon-token": re.compile(r"Atn[ar]\|(?!FAKE-)"),
    "hex": re.compile(r"[0-9a-fA-F]{32,}"),
    "base64": re.compile(r"[A-Za-z0-9+/_-]{40,}"),
}
EMAIL = re.compile(r"[\w.+-]+@[\w-]+(?:\.[\w-]+)+")
LONG_TEXT = 100

ACCOUNT_KINDS = ("library", "wishlist")
"""Recording kinds that hold the account's own lists, rather than catalog answers to public queries."""
SYNTHETIC_DAY = "2000-01-01"
_TIMESTAMP = re.compile(r"^\d{4}-\d{2}-\d{2}(?:([T ])\d{2}:\d{2}:\d{2}(\.\d+)?(.*))?$")

COVER_URL = "https://example.invalid/cover.jpg"
REDACTED_URL = "https://example.invalid/redacted"


def _key_words(key: str) -> list[str]:
    return [w.lower() for w in re.findall(r"[A-Z]?[a-z0-9]+|[A-Z]+(?![a-z])", key)]


def _label(key: str) -> str:
    return key[:1].upper() + key[1:] if key else "Value"


def looks_secret(value: str) -> bool:
    return any(p.search(value) for p in TOKEN_PATTERNS.values())


def _is_url(value: str) -> bool:
    return value.startswith(("https://", "http://", "//"))


def _host(value: str) -> str:
    rest = value.split("//", 1)[1] if "//" in value else ""
    return rest.split("/", 1)[0].split("?", 1)[0].split(":", 1)[0].lower()


def _synthetic_time(original: str, n: int) -> str:
    """`original`'s shape on 2000-01-01, `n` seconds past midnight; its sub-second digits become zeros."""
    match = _TIMESTAMP.match(original)
    if match is None or match.group(1) is None:
        return SYNTHETIC_DAY
    separator, subsecond, zone = match.group(1), match.group(2) or "", match.group(3)
    clock = f"{n // 3600 % 24:02d}:{n // 60 % 60:02d}:{n % 60:02d}"
    return f"{SYNTHETIC_DAY}{separator}{clock}{'.' + '0' * (len(subsecond) - 1) if subsecond else ''}{zone}"


class Sanitizer:
    def __init__(self, *, max_list_items: int = 3, account: bool = False) -> None:
        self.max_list_items = max_list_items
        self.account = account
        self._maps: dict[str, dict[Any, Any]] = {}
        # Original strings that were replaced, so a caller can check none survive anywhere in the output.
        self.replaced: set[str] = set()

    def _stable(self, kind: str, original: Any, make: Any) -> Any:
        table = self._maps.setdefault(kind, {})
        if original not in table:
            table[original] = make(len(table) + 1)
        if isinstance(original, str):
            self.replaced.add(original)
        elif isinstance(original, (int, float)) and not isinstance(original, bool):
            self.replaced.add(str(original))  # a replaced number must not reappear inside some other string
        return table[original]

    def sanitize(self, obj: Any) -> Any:
        return self._walk(obj, "", ())

    def page_token(self, value: str) -> str:
        """A stable fake for an opaque pagination token (such as a sync-token response header)."""
        return str(self._stable("page-token", value, lambda n: f"PAGE-TOKEN-{n}"))

    def _walk(self, obj: Any, key: str, ancestors: tuple[str, ...]) -> Any:
        if isinstance(obj, dict):
            return {k: self._walk(v, str(k), (*ancestors, str(k))) for k, v in obj.items()}
        if isinstance(obj, list):
            return [self._walk(v, key, ancestors) for v in obj[: self.max_list_items]]
        return self._scalar(obj, key, ancestors)

    def _scalar(self, value: Any, key: str, ancestors: tuple[str, ...]) -> Any:
        if value is None or isinstance(value, bool):
            return value
        words = set(_key_words(key))
        lower = key.lower()
        if isinstance(value, (int, float)):
            if lower in PAGINATION_KEYS:
                return value
            if SECRET_KEY.search(key):
                self.replaced.add(str(value))
                return "REDACTED"
            if words & ID_WORDS:
                return self._stable("int-id", value, lambda n: n)
            if "isbn" in lower or (isinstance(value, int) and ISBN.match(str(value))):
                return int(self._stable("isbn", str(value), lambda n: f"97800000000{n:02d}"))
            if "asin" in lower:
                return self._stable("asin", str(value), lambda n: f"B0TEST{n:04d}")
            if FINGERPRINT_KEY.search(key):
                return self._stable("number", value, lambda n: type(value)(n * 100))
            return value
        if not isinstance(value, str):
            return value
        if value == "":
            return value
        if key == "iFile":  # Kindle KWS cover image file names identify the book
            return str(self._stable("ifile", value, lambda n: f"sample-image-{n}.jpg"))

        if lower in PAGINATION_KEYS:
            if looks_secret(value) or len(value) > 32:
                return self._stable("page-token", value, lambda n: f"PAGE-TOKEN-{n}")
            return value
        if "token" in lower or SECRET_KEY.search(key):
            self.replaced.add(value)
            return "REDACTED"

        if _is_url(value) or (words & URL_WORDS and value.startswith("/")):
            return self._url(value, ancestors)
        if "asin" in lower:
            return self._stable("asin", value, lambda n: f"B0TEST{n:04d}")
        if "isbn" in lower:
            return self._stable("isbn", value, lambda n: f"97800000000{n:02d}")
        if ISO_DATE.match(value):  # catalog dates may stay, even under an id-like key such as purchase_date
            if self.account and not value.startswith(SYNTHETIC_DAY):  # the account's own history
                return str(self._stable("account-time", value, lambda n: _synthetic_time(value, n)))
            return DATE.sub("2000-01-01", value) if BOOK_DATE_KEY.search(key) else value
        if words & ID_WORDS:
            return self._id(value)
        if PERSONAL_KEY.search(key) and not any(SAFE_ANCESTOR.search(a) for a in ancestors):
            label = _label(key)
            return self._stable(f"key:{key}", value, lambda n: f"Sample {label} {n}")
        if BOOK_DATE_KEY.search(key) and DATE.search(value):
            return DATE.sub("2000-01-01", value)

        if ASIN.match(value):
            return self._stable("asin", value, lambda n: f"B0TEST{n:04d}")
        if ISBN.match(value):
            return self._stable("isbn", value, lambda n: f"97800000000{n:02d}")
        if UUID.match(value):
            return self._id(value)
        if looks_secret(value) or EMAIL.search(value):
            self.replaced.add(value)
            return "REDACTED"
        # Default-deny for free text: enums and codes have no spaces, while names, titles, addresses and messages
        # under keys not listed above almost always do.
        if len(value) > LONG_TEXT or WHITESPACE.search(value):
            return self._stable("text", value, lambda n: f"Sample Text {n}")
        return value

    def _id(self, value: str) -> str:
        if UUID.match(value):
            return str(self._stable("uuid", value, lambda n: f"00000000-0000-4000-8000-{n:012d}"))
        return str(self._stable("id", value, lambda n: f"SAMPLE-ID-{n}"))

    def _url(self, value: str, ancestors: tuple[str, ...]) -> str:
        if value in (COVER_URL, "//example.invalid/cover.jpg"):  # already a placeholder: keep it (idempotent)
            return value
        self.replaced.add(value)
        is_cover = _host(value) in COVER_HOSTS or any(COVER_WORDS.search(a) for a in ancestors)
        if not is_cover:
            return REDACTED_URL if _is_url(value) else "/redacted"
        return "//example.invalid/cover.jpg" if value.startswith("//") else COVER_URL


def sanitize(obj: Any, *, max_list_items: int = 3, account: bool = False) -> Any:
    """Return a sanitized copy of a decoded JSON value (see module docstring and `Sanitizer`)."""
    return Sanitizer(max_list_items=max_list_items, account=account).sanitize(obj)


def load_denylist(path: Path) -> list[str]:
    """Read a denylist file: one string per line, matched case-insensitively. Missing file → empty list."""
    try:
        lines = path.read_text(encoding="utf-8").splitlines()
    except OSError:
        return []
    return [line.strip().lower() for line in lines if line.strip()]


@functools.lru_cache(maxsize=8)
def _denylist_pattern(entries: tuple[str, ...]) -> re.Pattern[str] | None:
    """One case-insensitive pattern for the whole denylist. An entry matches only as whole words: not inside a longer
    word (a short name inside `personalizedActions` is no leak), whatever characters the entry starts or ends with.
    Only letters extend a word, so an entry next to digits or `_` still matches (`name88`, `user_name`)."""
    if not entries:
        return None
    alternatives = "|".join(re.escape(entry) for entry in sorted(set(entries), key=len, reverse=True))
    return re.compile(rf"(?<![^\W\d_])(?:{alternatives})(?![^\W\d_])", re.IGNORECASE)


def _denylisted(texts: Iterable[str], denylist: Iterable[str]) -> bool:
    pattern = _denylist_pattern(tuple(denylist))
    return pattern is not None and any(pattern.search(text) for text in texts)


def _pattern_hits(text: str) -> list[str]:
    hits = [name for name, pattern in TOKEN_PATTERNS.items() if pattern.search(text)]
    if EMAIL.search(text):
        hits.append("email")
    return hits


def scan_text(text: str, denylist: Iterable[str]) -> list[str]:
    """Names of the leak rules `text` breaks (token patterns, email shapes, denylisted strings as whole words). Never
    the matches."""
    return _pattern_hits(text) + (["denylist"] if _denylisted([text], denylist) else [])


def _strings(obj: Any) -> Iterator[str]:
    """Every string in a decoded JSON value: keys and values."""
    if isinstance(obj, dict):
        for key, value in obj.items():
            yield str(key)
            yield from _strings(value)
    elif isinstance(obj, list):
        for value in obj:
            yield from _strings(value)
    elif isinstance(obj, str):
        yield obj


def scan_json(obj: Any, denylist: Iterable[str]) -> list[str]:
    """`scan_text` for a decoded JSON value: the token and email rules read the whole serialized text; the denylist
    reads each key and string value on its own, as whole words (so `personalizedActionOutput` is structure, while an
    object keyed by a personal string is a leak)."""
    return _pattern_hits(json.dumps(obj, ensure_ascii=False)) + (
        ["denylist"] if _denylisted(_strings(obj), denylist) else []
    )
