"""The Audible recorder's scrubbing: the account's purchase, library and wishlist times and its list sizes never reach
a fixture or meta file."""

import json
from pathlib import Path
from types import ModuleType
from typing import Any

import pytest
import respx
from op_helpers import AMAZON_TOKENS, FIXTURES

from dogear_proxy.http_client import HttpClient
from dogear_proxy.schemas import AmazonTokens

SCRIPTS = Path(__file__).resolve().parents[2] / "scripts"
# Stand-ins for an account's real times, newest last.
REAL_TIMES = ["2026-12-08T15:47:35.908Z", "2026-12-08T15:47:42.539Z", "2026-12-08T15:47:58.852Z"]
SYNTHETIC = ["2000-01-01T00:00:00.000Z", "2000-01-01T00:00:01.000Z", "2000-01-01T00:00:02.000Z"]


@pytest.fixture
def recorder(monkeypatch: pytest.MonkeyPatch) -> ModuleType:
    monkeypatch.syspath_prepend(str(SCRIPTS))
    import recorders.audible as module  # scripts/ is importable only once it is on sys.path

    monkeypatch.setattr(module, "amazon_tokens", lambda: AmazonTokens.model_validate(AMAZON_TOKENS))
    return module


def library_items(times: list[str]) -> list[dict[str, Any]]:
    return [{"title": f"t{i}", "purchase_date": t, "library_status": {"date_added": t}} for i, t in enumerate(times)]


def test_scrub_library_keeps_order_and_drops_real_times(recorder: ModuleType) -> None:
    body = {"items": library_items([REAL_TIMES[2], REAL_TIMES[0], REAL_TIMES[1]])}
    scrubbed = recorder.scrub_library(body)
    assert [i["purchase_date"] for i in scrubbed["items"]] == [SYNTHETIC[2], SYNTHETIC[0], SYNTHETIC[1]]
    assert [i["library_status"]["date_added"] for i in scrubbed["items"]] == [SYNTHETIC[2], SYNTHETIC[0], SYNTHETIC[1]]
    text = json.dumps(scrubbed)
    assert not any(t in text for t in REAL_TIMES)


def test_scrub_wishlist_replaces_added_times(recorder: ModuleType) -> None:
    body = {"products": [{"added_timestamp": REAL_TIMES[1]}, {"added_timestamp": REAL_TIMES[0]}, {}]}
    scrubbed = recorder.scrub_wishlist(body)
    assert [p.get("added_timestamp") for p in scrubbed["products"]] == [SYNTHETIC[1], SYNTHETIC[0], None]


@respx.mock
async def test_library_page_reports_kept_count_not_library_size(recorder: ModuleType) -> None:
    respx.get("https://api.audible.com/1.0/library").respond(
        200, json={"items": library_items(REAL_TIMES * 2)}, headers={"total-count": "201"}
    )
    endpoint, hosts, pages = recorder.library()
    http = HttpClient(hosts)
    try:
        page = await anext(pages(http, endpoint, recorder.RecordOptions(queries=())))
    finally:
        await http.aclose()
    assert len(page.items) == recorder.RECORDED_ITEMS == 3
    assert page.response_headers == {"total-count": "3"}
    assert page.more is False
    assert not any(t in json.dumps(page.body) for t in REAL_TIMES)


@respx.mock
async def test_wishlist_page_reports_kept_count_not_wishlist_size(recorder: ModuleType) -> None:
    products = [{"title": f"t{i}", "added_timestamp": REAL_TIMES[i % 3]} for i in range(11)]
    respx.get("https://api.audible.com/1.0/wishlist").respond(200, json={"products": products, "total_results": 61})
    endpoint, hosts, pages = recorder.wishlist()
    http = HttpClient(hosts)
    try:
        page = await anext(pages(http, endpoint, recorder.RecordOptions(queries=())))
    finally:
        await http.aclose()
    assert len(page.items) == 3
    assert page.body["total_results"] == 3
    assert page.more is True  # paged by the real total (61 > 50) before it was replaced
    assert page.response_headers == {}


def test_committed_audible_fixtures_hold_only_synthetic_account_times() -> None:
    texts = {p.name: p.read_text(encoding="utf-8") for p in (FIXTURES / "audible").glob("*.json")}
    for name, text in texts.items():
        data = json.loads(text)
        for key in ("purchase_date", "date_added", "added_timestamp"):
            for value in _values(data, key):
                assert value.startswith("2000-01-01T"), f"{name}: {key} is not synthetic"
    meta = json.loads(texts["library_meta.json"])
    assert all(page["items_in_response"] <= 3 for page in meta["pages"])
    assert all(page.get("response_headers", {}).get("total-count") in (None, "3") for page in meta["pages"])
    assert all(page["items_in_response"] <= 3 for page in json.loads(texts["wishlist_meta.json"])["pages"])


def _values(data: Any, key: str) -> list[Any]:
    if isinstance(data, dict):
        found = [v for k, v in data.items() if k == key and isinstance(v, str)]
        return found + [x for v in data.values() for x in _values(v, key)]
    if isinstance(data, list):
        return [x for v in data for x in _values(v, key)]
    return []
