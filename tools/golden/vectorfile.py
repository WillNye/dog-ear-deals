"""Write one golden-vector file in the web contract's format (web-contracts §5.3).

Every file is `tools/golden/vectors/<name>.json`:

    {"name": "<name>", "version": 1,
     "source": {"repo": "tbr-deal-finder", "commit": "<short HEAD of the source repo>",
                "function": "<dotted Python reference>", "libs": {"<dist>": "<version>"}},
     "cases": [{"id": "<unique-kebab-case>", "args": [<positional args>], "expected": <exact JSON result>}]}

Generators import this from the source app's venv (run with `-I`, so they put their own directory on `sys.path`).
Only inputs where the Python reference succeeds go into a file. Inputs are synthetic: no real user data.
"""

import importlib.metadata
import json
import re
import subprocess
from collections.abc import Sequence
from pathlib import Path
from typing import Any

SOURCE_REPO = Path("/Users/will/workspace/tbr-deal-finder")
VECTORS = Path(__file__).resolve().parent / "vectors"
VERSION = 1
_ID = re.compile(r"^[a-z0-9]+(?:-[a-z0-9]+)*$")


def source_commit() -> str:
    return subprocess.run(
        ["git", "-C", str(SOURCE_REPO), "rev-parse", "--short=7", "HEAD"],
        check=True,
        capture_output=True,
        text=True,
    ).stdout.strip()


def write_vectors(name: str, function: str, cases: list[dict[str, Any]], libs: Sequence[str] = ()) -> Path:
    """Write `vectors/<name>.json`. Each case is `{"id", "args", "expected"}`; ids must be unique kebab-case and
    `args` a list. `libs` are distribution names whose installed versions are recorded."""
    ids = [case["id"] for case in cases]
    bad = [i for i in ids if not isinstance(i, str) or not _ID.fullmatch(i)]
    if bad:
        raise ValueError(f"{name}: ids must be kebab-case: {bad}")
    duplicates = sorted({i for i in ids if ids.count(i) > 1})
    if duplicates:
        raise ValueError(f"{name}: duplicate ids: {duplicates}")
    for case in cases:
        if set(case) != {"id", "args", "expected"} or not isinstance(case["args"], list):
            raise ValueError(f"{name}: case {case.get('id')} must be {{id, args: [...], expected}}")
    if not cases:
        raise ValueError(f"{name}: no cases")
    document = {
        "name": name,
        "version": VERSION,
        "source": {
            "repo": SOURCE_REPO.name,
            "commit": source_commit(),
            "function": function,
            "libs": {lib: importlib.metadata.version(lib) for lib in libs},
        },
        "cases": cases,
    }
    VECTORS.mkdir(parents=True, exist_ok=True)
    path = VECTORS / f"{name}.json"
    path.write_text(json.dumps(document, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    return path
