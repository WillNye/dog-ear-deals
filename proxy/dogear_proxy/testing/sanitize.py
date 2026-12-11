"""Sanitize recorded retailer responses in memory before they are written as fixtures, and scan text for leaks.

The repo is public: when in doubt, redact. Replacements are stable within one `Sanitizer` (the same original value
gets the same sample), so cross-references inside a page stay consistent. Pagination fields keep their values unless
they look like secrets."""

import re
from collections.abc import Iterable
from pathlib import Path
from typing import Any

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


class Sanitizer:
    def __init__(self, *, max_list_items: int = 3) -> None:
        self.max_list_items = max_list_items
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
                return self._stable("asin", str(value), lambda n: f"B0TEST0000{n}")
            if FINGERPRINT_KEY.search(key):
                return self._stable("number", value, lambda n: type(value)(n * 100))
            return value
        if not isinstance(value, str):
            return value
        if value == "":
            return value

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
            return self._stable("asin", value, lambda n: f"B0TEST0000{n}")
        if "isbn" in lower:
            return self._stable("isbn", value, lambda n: f"97800000000{n:02d}")
        if ISO_DATE.match(value):  # dates may stay, even under an id-like key such as purchase_date
            return DATE.sub("2000-01-01", value) if BOOK_DATE_KEY.search(key) else value
        if words & ID_WORDS:
            return self._id(value)
        if PERSONAL_KEY.search(key) and not any(SAFE_ANCESTOR.search(a) for a in ancestors):
            label = _label(key)
            return self._stable(f"key:{key}", value, lambda n: f"Sample {label} {n}")
        if BOOK_DATE_KEY.search(key) and DATE.search(value):
            return DATE.sub("2000-01-01", value)

        if ASIN.match(value):
            return self._stable("asin", value, lambda n: f"B0TEST0000{n}")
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


def sanitize(obj: Any, *, max_list_items: int = 3) -> Any:
    """Return a sanitized copy of a decoded JSON value (see module docstring and `Sanitizer`)."""
    return Sanitizer(max_list_items=max_list_items).sanitize(obj)


def load_denylist(path: Path) -> list[str]:
    """Read a denylist file: one string per line, matched case-insensitively. Missing file → empty list."""
    try:
        lines = path.read_text(encoding="utf-8").splitlines()
    except OSError:
        return []
    return [line.strip().lower() for line in lines if line.strip()]


def scan_text(text: str, denylist: Iterable[str]) -> list[str]:
    """Names of the leak rules `text` breaks (token patterns, email shapes, denylisted strings). Never the matches."""
    hits = [name for name, pattern in TOKEN_PATTERNS.items() if pattern.search(text)]
    if EMAIL.search(text):
        hits.append("email")
    lowered = text.lower()
    if any(entry in lowered for entry in denylist):
        hits.append("denylist")
    return hits
