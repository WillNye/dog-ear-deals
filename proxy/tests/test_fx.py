from pathlib import Path

import httpx
import respx

from dogear_proxy.fx import ECB_URL, FX_CURRENCIES, fetch_ecb_rates, parse_ecb_xml
from dogear_proxy.http_client import HttpClient

FIXTURE = Path(__file__).parent / "fixtures" / "ecb" / "eurofxref-daily.xml"


def test_parse_fixture() -> None:
    xml = FIXTURE.read_bytes()
    fx = parse_ecb_xml(xml)
    assert f"time='{fx.date}'" in xml.decode()
    assert fx.per_eur["USD"] > 0
    assert fx.per_eur["EUR"] == 1.0
    assert set(fx.per_eur) == {*FX_CURRENCIES, "EUR"}
    assert fx.model_dump(by_alias=True)["perEur"]["EUR"] == 1.0


@respx.mock
async def test_fetch() -> None:
    respx.get(ECB_URL).mock(return_value=httpx.Response(200, content=FIXTURE.read_bytes()))
    http = HttpClient(frozenset({"www.ecb.europa.eu"}))
    try:
        fx = await fetch_ecb_rates(http)
    finally:
        await http.aclose()
    assert fx.per_eur["EUR"] == 1.0


@respx.mock
async def test_fetch_error_status_raises() -> None:
    respx.get(ECB_URL).mock(return_value=httpx.Response(503))
    http = HttpClient(frozenset({"www.ecb.europa.eu"}))
    try:
        with __import__("pytest").raises(httpx.HTTPStatusError):
            await fetch_ecb_rates(http)
    finally:
        await http.aclose()
