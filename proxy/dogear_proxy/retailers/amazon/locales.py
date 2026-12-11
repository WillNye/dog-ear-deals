"""Amazon/Audible locale table (audible/localization.py). Brazil (`br`) has no entry: Amazon sign-in is unavailable."""

from dataclasses import dataclass

from dogear_proxy.schemas import Locale


@dataclass(frozen=True)
class AmazonLocale:
    country_code: str
    domain: str
    marketplace_id: str


AMAZON_LOCALES: dict[Locale, AmazonLocale] = {
    "us": AmazonLocale("us", "com", "AF2M0KC94RCEA"),
    "ca": AmazonLocale("ca", "ca", "A2CQZ5RBY40XE"),
    "uk": AmazonLocale("uk", "co.uk", "A2I9A3Q2GNFNGQ"),
    "au": AmazonLocale("au", "com.au", "AN7EY7DTAW63G"),
    "fr": AmazonLocale("fr", "fr", "A2728XDNODOQ8T"),
    "de": AmazonLocale("de", "de", "AN7V1F1VY261K"),
    "it": AmazonLocale("it", "it", "A2N7FU2W2BU2ZC"),
    "es": AmazonLocale("es", "es", "ALMIKO4SZCSAR"),
    "in": AmazonLocale("in", "in", "AJO3FBRUE6J4S"),
    "jp": AmazonLocale("jp", "co.jp", "A1QAP3MOU4173J"),
}
