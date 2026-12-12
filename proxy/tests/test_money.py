from decimal import Decimal
from typing import get_args

import pytest

from dogear_proxy.money import REGION_CURRENCY, minor_exponent, parse_price_text, resolve_currency, to_minor
from dogear_proxy.schemas import Locale


def test_region_currency_all_locales() -> None:
    assert set(REGION_CURRENCY) == set(get_args(Locale))
    assert REGION_CURRENCY == {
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


def test_minor_exponent() -> None:
    assert minor_exponent("JPY") == 0
    assert minor_exponent("USD") == minor_exponent("EUR") == minor_exponent("INR") == 2


def test_to_minor() -> None:
    assert to_minor(14.99, "USD") == 1499
    assert to_minor("1500", "JPY") == 1500
    assert to_minor(9.995, "USD") == 1000
    assert to_minor(0, "EUR") == 0
    assert to_minor(Decimal("12.345"), "EUR") == 1235
    assert to_minor(1500.4, "JPY") == 1500
    assert to_minor(1500.5, "JPY") == 1501
    assert to_minor(0.1 + 0.2, "USD") == 30
    for bad in (-1, "-0.01", float("nan"), "NaN", "abc", "", float("inf"), True):
        with pytest.raises(ValueError):
            to_minor(bad, "USD")  # type: ignore[arg-type]


def test_parse_price_text_symbols() -> None:
    assert parse_price_text("$14.99") == (Decimal("14.99"), None)
    assert parse_price_text("US$14.99") == (Decimal("14.99"), "USD")
    assert parse_price_text("CA$9.99") == (Decimal("9.99"), "CAD")
    assert parse_price_text("C$9.99") == (Decimal("9.99"), "CAD")
    assert parse_price_text("A$12.00") == (Decimal("12.00"), "AUD")
    assert parse_price_text("AU$12.00") == (Decimal("12.00"), "AUD")
    assert parse_price_text("NZ$22.50") == (Decimal("22.50"), "NZD")
    assert parse_price_text("£7.49") == (Decimal("7.49"), "GBP")
    assert parse_price_text("₹299") == (Decimal(299), "INR")
    assert parse_price_text("￥1500") == (Decimal(1500), "JPY")
    assert parse_price_text("14.99 USD") == (Decimal("14.99"), "USD")
    assert parse_price_text("EUR 9,99") == (Decimal("9.99"), "EUR")


def test_parse_price_text_separators() -> None:
    assert parse_price_text("€12,99") == (Decimal("12.99"), "EUR")
    assert parse_price_text("1.234,56 €") == (Decimal("1234.56"), "EUR")
    assert parse_price_text("$1,234.56") == (Decimal("1234.56"), None)
    assert parse_price_text("¥1,500") == (Decimal(1500), "JPY")
    assert parse_price_text("R$ 19,90") == (Decimal("19.90"), "BRL")
    assert parse_price_text("1\u00a0234,56\u00a0€") == (Decimal("1234.56"), "EUR")
    assert parse_price_text("$1,234") == (Decimal(1234), None)
    assert parse_price_text("$12,3") == (Decimal(123), None)


def test_parse_price_text_rejects() -> None:
    for text in ("Free", "", "$", "€", "  "):
        with pytest.raises(ValueError):
            parse_price_text(text)


def test_resolve_currency_precedence() -> None:
    assert resolve_currency("GBP", "EUR", "USD") == "GBP"
    assert resolve_currency("gbp", "EUR", "USD") == "EUR"
    assert resolve_currency(None, "EUR", "USD") == "EUR"
    assert resolve_currency(840, None, "USD") == "USD"
    assert resolve_currency("", None, "CAD") == "CAD"
    assert resolve_currency("GBPX", None, "CAD") == "CAD"


def test_parse_price_text_full_width_digits() -> None:
    """Japanese stores may print full-width digits and separators: "￥１，５００" is 1500, never 1."""
    assert parse_price_text("￥１，５００") == (Decimal(1500), "JPY")
    assert parse_price_text("１，２３４．５６ ＵＳＤ") == (Decimal("1234.56"), "USD")
    assert parse_price_text("＄９．９９") == (Decimal("9.99"), None)


def test_parse_price_text_leading_decimal_point() -> None:
    assert parse_price_text("$.99") == (Decimal("0.99"), None)
    assert parse_price_text("£.5") == (Decimal("0.5"), "GBP")
    assert parse_price_text("US$.99") == (Decimal("0.99"), "USD")


def test_parse_price_text_abbreviation_dot_is_not_a_decimal_point() -> None:
    """Spaces are dropped before matching, so "Rs. 499" reads "Rs.499": the dot ends the abbreviation."""
    assert parse_price_text("Rs. 499") == (Decimal(499), None)
    assert parse_price_text("approx. 5.99") == (Decimal("5.99"), None)
    assert parse_price_text("approx. $.99") == (Decimal("0.99"), None)


def test_parse_price_text_rejects_other_digits_and_negatives() -> None:
    for text in (
        "١٢٣",  # Arabic-Indic digits
        "₹१२३",  # Devanagari digits
        "-3.00",
        "−3.00",  # Unicode minus sign
        "-$3.00",
        "$−3.00",
        "–€3,00",  # en dash
        "－￥１００",  # full-width hyphen-minus
    ):
        with pytest.raises(ValueError):
            parse_price_text(text)
    assert parse_price_text("$3.00 - $5.00") == (Decimal("3.00"), None)  # a range: the first price


def test_parse_price_text_rejects_compatibility_digits() -> None:
    """Only full-width forms count as ASCII: superscript cents ("$9⁹⁹"), circled digits and vulgar fractions are
    not read as plain digits (NFKC would make "$9⁹⁹" 999, a fake 100x "discount" against $9.99)."""
    for text in ("$9⁹⁹", "$9.⁹⁹", "①", "$①", "½", "$1½", "$1⁄2", "€2₅"):
        with pytest.raises(ValueError):
            parse_price_text(text)


def test_parse_price_text_hyphen_in_a_word_is_not_a_minus() -> None:
    assert parse_price_text("Pre-order: $9.99") == (Decimal("9.99"), None)
    assert parse_price_text("e-book $4.99") == (Decimal("4.99"), None)
    assert parse_price_text("Pre-order price: US$ 4.99") == (Decimal("4.99"), "USD")
    for text in ("Pre-order: -$9.99", "USD -3.00", "- USD 3.00", "-Rs. 499", "Sale: − £3"):
        with pytest.raises(ValueError):
            parse_price_text(text)
