"""ECB daily euro reference rates."""

from xml.etree import ElementTree

from pydantic import Field

from dogear_proxy.http_client import HttpClient
from dogear_proxy.schemas import CamelModel

ECB_URL = "https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml"
FX_CURRENCIES = ("USD", "GBP", "CAD", "AUD", "NZD", "JPY", "INR", "BRL")
_NS = {"e": "http://www.ecb.int/vocabulary/2002-08-01/eurofxref"}


class FxResponse(CamelModel):
    date: str
    per_eur: dict[str, float] = Field(description="Units of each currency per 1 EUR")


def parse_ecb_xml(xml: bytes) -> FxResponse:
    day = ElementTree.fromstring(xml).find("e:Cube/e:Cube[@time]", _NS)
    if day is None:
        raise ValueError("no rates in ECB response")
    rates = {c.attrib["currency"]: float(c.attrib["rate"]) for c in day.findall("e:Cube", _NS)}
    per_eur = {code: rates[code] for code in FX_CURRENCIES if code in rates}
    per_eur["EUR"] = 1.0
    return FxResponse(date=day.attrib["time"], per_eur=per_eur)


async def fetch_ecb_rates(http: HttpClient) -> FxResponse:
    resp = await http.request("GET", ECB_URL)
    resp.raise_for_status()
    return parse_ecb_xml(resp.content)
