"""Args, items and done states of the wishlist, search and price ops (and the incremental library args).

The site sends book lists and identifiers; the proxy reports raw facts per book. Identifiers that reach upstream URLs
(ASINs, ISBNs) must match strict patterns, so nothing such as `../`, `?`, `,` or `#` is ever interpolated.

The 64 KB body limit (`app.MAX_BODY_BYTES`) counts UTF-8 bytes. The count and length limits here (characters) keep the
largest plain-ASCII batch (with a 6 KB Amazon token bundle) under it, about 51 KB; accented or CJK text takes 2-3
bytes per character and can pass it, and then the whole batch is a 413. So the client sizes each batch by its encoded
bytes as well as by count (web/src/transport/batching.ts `fitBatches`) and never sends an oversized request.
"""

import re
from collections.abc import Sequence
from typing import Annotated, Any, Literal, Self

from pydantic import AfterValidator, ConfigDict, Field, StringConstraints, field_validator, model_validator

from dogear_proxy.schemas import BookFormat, CamelModel, LibraryRetailer, OpArgs

CURSOR_MAX_CHARS = 16_384
"""Longest cursor accepted, and so the longest one emitted. Kobo sync tokens are opaque upstream values of unknown
length; this leaves them room while staying far under the 65,536-byte request body limit."""
MAX_BOOKS = 50
MAX_ASINS = 300
MAX_ISBNS = 100
_CURRENCY = re.compile(r"^[A-Z]{3}$")

QueryKey = Annotated[str, StringConstraints(pattern=r"^[A-Za-z0-9_.:-]{1,64}$")]
"""The site's handle for one book in a batch; every outcome echoes it."""
Asin = Annotated[str, StringConstraints(pattern=r"^[A-Z0-9]{10}$")]


def _ascii_digits(value: str) -> str:
    # `\d` in the pattern also matches non-ASCII digits (such as Arabic-Indic ones) in Python; ISBNs are ASCII.
    if not value.isascii():
        raise ValueError("ISBNs are ASCII digits")
    return value


Isbn = Annotated[str, StringConstraints(pattern=r"^(?:\d{13}|\d{9}[\dX])$"), AfterValidator(_ascii_digits)]


def _unique[T](values: Sequence[T], what: str) -> None:
    if len(set(values)) != len(values):
        raise ValueError(f"duplicate {what}")


class BookQuery(OpArgs):
    """One book to look up. `title` and `authors` are as the site stores them (raw, comma-joined authors); the
    proxy normalizes them the way the source app does before searching and matching."""

    key: QueryKey
    title: str = Field(min_length=1, max_length=300)
    authors: str = Field(max_length=500)


class BooksArgs(OpArgs):
    """A batch of books to search for. Keys are unique within the batch."""

    books: list[BookQuery] = Field(min_length=1, max_length=MAX_BOOKS)

    @field_validator("books")
    @classmethod
    def _unique_keys(cls, books: list[BookQuery]) -> list[BookQuery]:
        _unique([b.key for b in books], "keys")
        return books


class KoboSearchArgs(BooksArgs):
    """Kobo searches one format per call."""

    format: BookFormat


class KindlePriceArgs(OpArgs):
    asins: list[Asin] = Field(min_length=1, max_length=MAX_ASINS)

    @field_validator("asins")
    @classmethod
    def _unique_asins(cls, asins: list[str]) -> list[str]:
        _unique(asins, "ASINs")
        return asins


class LibroPriceArgs(OpArgs):
    isbns: list[Isbn] = Field(min_length=1, max_length=MAX_ISBNS)

    @field_validator("isbns")
    @classmethod
    def _unique_isbns(cls, isbns: list[str]) -> list[str]:
        _unique(isbns, "ISBNs")
        return isbns


class WishlistArgs(OpArgs):
    """Wishlist ops take no args."""


class AudibleLibraryArgs(OpArgs):
    """`since`: epoch milliseconds of the newest purchase already stored, for an incremental read."""

    since: int | None = Field(default=None, ge=0)


class KindleLibraryArgs(OpArgs):
    """`since`: the newest ASIN already stored (the library is read newest first, up to it)."""

    since: Asin | None = None


class KoboLibraryArgs(OpArgs):
    """`syncToken`: the `done.state.syncToken` of the last full or incremental sync."""

    sync_token: str | None = Field(default=None, min_length=1, max_length=CURSOR_MAX_CHARS)


OutcomeReason = Literal["not_found", "no_match", "not_for_sale", "throttled", "unavailable", "no_offer", "rejected"]
"""Why an outcome is not `found`/`priced`:

| Status | Reason | Meaning |
|---|---|---|
| unknown | `not_found` | no results |
| unknown | `no_match` | results, none matched (also an empty normalized title) |
| unknown | `not_for_sale` | Kindle borrow-only |
| skip | `throttled` | gave up after backoff |
| skip | `unavailable` | transient failure for this book |
| skip | `no_offer` | matched but nothing priceable |
| skip | `rejected` | Kindle session refused after refresh |
"""

WishlistRetailer = Literal["audible", "chirp", "librofm", "kobo_ebook", "kobo_audiobook"]


class WishlistItem(CamelModel):
    """One wishlisted book from a wishlist op. Like `LibraryItem`, `title` and `authors` are raw (normalization is
    the site's job) and `authors` is comma-joined. ISBNs are digits only."""

    retailer: WishlistRetailer
    format: BookFormat
    title: str
    authors: str
    ebook_asin: str | None
    audiobook_isbn: str | None
    image_url: str | None


class MatchOutcome(CamelModel):
    """The result of looking up one `BookQuery` (`key` echoes it). `found` carries exactly one identifier and no
    reason; `not_found` and `skip` carry a reason:

    | Status | Reason | Meaning |
    |---|---|---|
    | unknown | `not_found` | no results |
    | unknown | `no_match` | results, none matched (also an empty normalized title) |
    | unknown | `not_for_sale` | Kindle borrow-only |
    | skip | `throttled` | gave up after backoff |
    | skip | `unavailable` | transient failure for this book |
    | skip | `no_offer` | matched but nothing priceable |
    | skip | `rejected` | Kindle session refused after refresh |

    (A match op reports the `unknown` rows with status `not_found`.)
    """

    key: str
    status: Literal["found", "not_found", "skip"]
    reason: OutcomeReason | None = None
    ebook_asin: str | None = None
    audiobook_isbn: str | None = None
    image_url: str | None = None

    @model_validator(mode="after")
    def _check(self) -> Self:
        if self.status == "found":
            if self.reason is not None:
                raise ValueError("a found outcome has no reason")
            if (self.ebook_asin is None) == (self.audiobook_isbn is None):
                raise ValueError("a found outcome has exactly one identifier")
        elif self.reason is None:
            raise ValueError("an outcome that is not found needs a reason")
        return self


class PriceOutcome(CamelModel):
    """The price of one book at one retailer (`key` echoes the request's key: a book key, ASIN or ISBN). Prices are
    integers in minor units of `currency`, the ISO 4217 code of the currency the retailer charges, as charged.

    | Status | Reason | Meaning |
    |---|---|---|
    | unknown | `not_found` | no results |
    | unknown | `no_match` | results, none matched (also an empty normalized title) |
    | unknown | `not_for_sale` | Kindle borrow-only |
    | skip | `throttled` | gave up after backoff |
    | skip | `unavailable` | transient failure for this book |
    | skip | `no_offer` | matched but nothing priceable |
    | skip | `rejected` | Kindle session refused after refresh |

    `priced` carries no reason, a currency and a `currentPrice`; any other status carries a reason and no prices.
    `altPrice` is Audible's `ws4v_upsell_price` (the Whispersync upsell), Kindle's `0` when a Kindle Unlimited borrow
    exists, or Kobo's member price. Only Audible sets `plusCatalog`. Memberships are applied by the site, not here.
    """

    key: str
    retailer: LibraryRetailer
    format: BookFormat
    status: Literal["priced", "unknown", "skip"]
    reason: OutcomeReason | None = None
    currency: str | None = None
    list_price: int | None = None
    current_price: int | None = None
    alt_price: int | None = None
    plus_catalog: bool | None = None
    product_url: str | None = None
    image_url: str | None = None

    @model_validator(mode="after")
    def _check(self) -> Self:
        prices = (self.list_price, self.current_price, self.alt_price)
        if self.status == "priced":
            if self.reason is not None:
                raise ValueError("a priced outcome has no reason")
            if self.currency is None or not _CURRENCY.fullmatch(self.currency):
                raise ValueError("a priced outcome needs an ISO 4217 currency")
            if self.current_price is None:
                raise ValueError("a priced outcome needs a current price")
            if any(price is not None and price < 0 for price in prices):
                raise ValueError("prices are never negative")
        else:
            if self.reason is None:
                raise ValueError("an outcome that is not priced needs a reason")
            if any(price is not None for price in prices):
                raise ValueError("an outcome that is not priced has no prices")
        return self


class RemovedBook(CamelModel):
    """A book a library sync reported as removed (Kobo: returned or refunded). `key` is the retailer it was removed
    from; `title` and `authors` are raw, like `LibraryItem`'s."""

    key: LibraryRetailer
    title: str
    authors: str


def _absent_not_null(schema: dict[str, Any]) -> None:
    """`DoneState`'s schema: an absent field is left out, never sent as null (except `syncToken`)."""
    for name, prop in schema.get("properties", {}).items():
        options = prop.get("anyOf")
        if name == "syncToken" or not isinstance(options, list):
            continue
        kept = [option for option in options if option != {"type": "null"}]
        prop.pop("anyOf")
        prop.pop("default", None)
        if len(kept) == 1:
            prop.update(kept[0])
        else:
            prop["anyOf"] = kept


class DoneState(CamelModel):
    """`done.state` of the paged and batch ops (`done.retryAfterMs` sits beside it on the line). Absent fields are
    unknown or not applicable.

    - `more`: the op stopped early; resume from the last checkpoint.
    - `incremental`: whether a library op honored `since`/`syncToken` (every library op sends it on its final
      `done`; Chirp and Libro.fm libraries are always full reads).
    - `syncToken`: Kobo's token for the next incremental sync (null: the next sync is a full one).
    - `newestAsin`: Kindle's next `since` (the newest purchase's ASIN).
    - `newestPurchaseMs`: Audible's next `since` (epoch ms of the newest purchase read, or the applied `since`).
    - `removed`: books the library sync reported as removed (Kobo: returned or refunded). They come only here,
      never as `item` lines, and each call's `done` lists only the removals that call read. A client must collect
      `removed` from every `done` of the continuation chain (each `more` resume) and apply the union; reading only
      the final `done` loses the removals of earlier calls.
    - `onlyOnSale`: the wishlist is partial (Chirp: only books on sale).

    In the exported schema every field is optional and only `syncToken` may be null, matching `wire()`."""

    model_config = ConfigDict(json_schema_serialization_defaults_required=False, json_schema_extra=_absent_not_null)

    more: bool | None = None
    incremental: bool | None = None
    sync_token: str | None = None
    newest_asin: str | None = None
    newest_purchase_ms: int | None = None
    removed: list[RemovedBook] | None = None
    only_on_sale: bool | None = None

    def wire(self) -> dict[str, Any]:
        """The state as it goes on the wire: camelCase, absent fields left out."""
        return self.model_dump(by_alias=True, exclude_none=True)
