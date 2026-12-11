"""Request schemas shared by the proxy routes and ops."""

from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field
from pydantic.alias_generators import to_camel

Locale = Literal["us", "ca", "uk", "au", "fr", "de", "it", "es", "jp", "in", "br"]
Provider = Literal["amazon", "chirp", "librofm", "kobo"]
# `rate_limited` is never sent by the proxy: the web transport reserves it for a 429 response (the WAF now blocks with a plain 403).
ErrorCode = Literal[
    "auth_expired",
    "throttled",
    "upstream_error",
    "bad_request",
    "unknown_op",
    "session_invalid",
    "disabled",
    "rate_limited",
]


class CamelModel(BaseModel):
    """Base model: snake_case in Python, camelCase on the wire; either is accepted on input."""

    model_config = ConfigDict(
        alias_generator=to_camel, populate_by_name=True, json_schema_serialization_defaults_required=True
    )


class OpArgs(CamelModel):
    """Base class for an op's `args` model. Unknown keys are rejected."""

    model_config = ConfigDict(extra="forbid")


class OpRequest(CamelModel):
    """The `/v1/op` envelope. It is not versioned (only each op's `v` is), and the site and proxy deploy in
    either order, so unknown top-level fields are ignored. Op args, by contrast, forbid unknown keys."""

    model_config = ConfigDict(extra="ignore")

    op: str
    v: int
    locale: Locale
    cursor: str | None = None
    args: dict[str, Any] = Field(default_factory=dict)
    tokens: dict[Provider, dict[str, Any]] = Field(default_factory=dict)


class AmazonTokens(CamelModel):
    """Amazon device registration, as the browser stores it. `access_token_expires_ms` is epoch milliseconds."""

    locale: Locale
    adp_token: str
    device_private_key: str
    access_token: str
    access_token_expires_ms: int
    refresh_token: str
    website_cookies: dict[str, str]
    store_authentication_cookie: dict[str, Any] | None
    device_serial: str
    device_name: str | None = None


class ChirpTokens(CamelModel):
    token: str


class LibroTokens(CamelModel):
    access_token: str


class KoboTokens(CamelModel):
    """Kobo device pairing, as the browser stores it (the source's persisted keys, minus `created_at`)."""

    device_id: str
    serial_number: str
    access_token: str
    refresh_token: str | None = None
    user_key: str
    user_id: str
    user_email: str | None = None


LibraryRetailer = Literal["audible", "kindle", "chirp", "librofm", "kobo_ebook", "kobo_audiobook"]
BookFormat = Literal["audiobook", "ebook"]


class LibraryItem(CamelModel):
    """One owned book from a library op. `title` and `authors` are raw (normalization is the site's job);
    `authors` is comma-joined like the source app's `Book.authors`. ISBNs are digits only."""

    retailer: LibraryRetailer
    format: BookFormat
    title: str
    authors: str
    ebook_asin: str | None
    audiobook_isbn: str | None
    image_url: str | None
