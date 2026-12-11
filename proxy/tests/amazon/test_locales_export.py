import importlib.util
from pathlib import Path

EXPORTED = Path(__file__).resolve().parents[3] / "web/src/amazon/fixtures/amazon_locales.json"
SCRIPT = Path(__file__).resolve().parents[2] / "scripts/export_amazon_locales.py"


def test_committed_locale_json_matches_the_python_table() -> None:
    spec = importlib.util.spec_from_file_location("export_amazon_locales", SCRIPT)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    assert EXPORTED.read_text(encoding="utf-8") == module.render(), (
        "run: uv run python scripts/export_amazon_locales.py ../web/src/amazon/fixtures/amazon_locales.json"
    )
