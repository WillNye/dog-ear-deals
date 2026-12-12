"""Regenerates web/src/core/text/unidecode-table.json from Python Unidecode (source venv: 1.4.0)."""
import importlib, importlib.metadata, json, pathlib
blocks = {}
for section in range(0xF00):              # unidecode returns nothing above U+EFFFF
    try:
        data = importlib.import_module(f"unidecode.x{section:03x}").data
    except ImportError:
        continue
    entries = [(data[i] if i < len(data) and data[i] is not None else "") for i in range(256)]
    if any(entries):
        blocks[str(section)] = entries
out = {"unidecode": importlib.metadata.version("Unidecode"), "blocks": blocks}
path = pathlib.Path(__file__).resolve().parents[1] / "src/core/text/unidecode-table.json"
path.write_text(json.dumps(out, ensure_ascii=True, separators=(",", ":")) + "\n")
