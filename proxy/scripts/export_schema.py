"""Export the proxy's wire models to one JSON Schema 2020-12 document (the source for the web app's types).

Usage: python scripts/export_schema.py <output path>
"""

import json
import sys
from pathlib import Path
from typing import Any, Literal

from pydantic import BaseModel, TypeAdapter
from pydantic.json_schema import models_json_schema

from dogear_proxy.app import SessionRequest, SessionResponse
from dogear_proxy.contracts import (
    AudibleLibraryArgs,
    BookQuery,
    BooksArgs,
    DoneState,
    KindleLibraryArgs,
    KindlePriceArgs,
    KoboLibraryArgs,
    KoboSearchArgs,
    LibroPriceArgs,
    MatchOutcome,
    PriceOutcome,
    WishlistArgs,
    WishlistItem,
)
from dogear_proxy.fx import FxResponse
from dogear_proxy.ops.auth_ops import (
    ChirpSignInArgs,
    DeregisterArgs,
    KoboActivatePollArgs,
    KoboActivateStartArgs,
    LibroSignInArgs,
    RegisterArgs,
)
from dogear_proxy.ops.common import LibraryArgs
from dogear_proxy.schemas import AmazonTokens, ChirpTokens, KoboTokens, LibraryItem, LibroTokens, OpRequest
from dogear_proxy.stream import (
    CheckpointLine,
    DoneLine,
    ErrorLine,
    HeartbeatLine,
    ItemLine,
    ProgressLine,
    StreamLine,
    TokensLine,
    WarningLine,
)

Mode = Literal["validation", "serialization"]

# The one list of exported models; later tasks append here. Requests use "validation" mode (fields with
# defaults stay optional for the sender); responses and stream lines use "serialization" mode (defaulted
# fields, such as each line's literal `type`, are always present, which is what makes the union narrowable).
MODELS: list[tuple[type[BaseModel], Mode]] = [
    (OpRequest, "validation"),
    (SessionRequest, "validation"),
    (SessionResponse, "serialization"),
    (FxResponse, "serialization"),
    (ItemLine, "serialization"),
    (ProgressLine, "serialization"),
    (TokensLine, "serialization"),
    (WarningLine, "serialization"),
    (CheckpointLine, "serialization"),
    (HeartbeatLine, "serialization"),
    (DoneLine, "serialization"),
    (ErrorLine, "serialization"),
    (AmazonTokens, "serialization"),
    (RegisterArgs, "validation"),
    (DeregisterArgs, "validation"),
    (ChirpTokens, "serialization"),
    (LibroTokens, "serialization"),
    (KoboTokens, "serialization"),
    (ChirpSignInArgs, "validation"),
    (LibroSignInArgs, "validation"),
    (KoboActivateStartArgs, "validation"),
    (KoboActivatePollArgs, "validation"),
    (LibraryItem, "serialization"),
    (LibraryArgs, "validation"),
    (BookQuery, "validation"),
    (BooksArgs, "validation"),
    (KoboSearchArgs, "validation"),
    (KindlePriceArgs, "validation"),
    (LibroPriceArgs, "validation"),
    (WishlistArgs, "validation"),
    (AudibleLibraryArgs, "validation"),
    (KindleLibraryArgs, "validation"),
    (KoboLibraryArgs, "validation"),
    (WishlistItem, "serialization"),
    (MatchOutcome, "serialization"),
    (PriceOutcome, "serialization"),
    (DoneState, "serialization"),
]


def _strip_titles(node: Any) -> Any:
    """Drop auto-generated `title`s: json-schema-to-typescript would turn each into a throwaway type alias."""
    if isinstance(node, dict):
        return {k: _strip_titles(v) for k, v in node.items() if not (k == "title" and isinstance(v, str))}
    if isinstance(node, list):
        return [_strip_titles(v) for v in node]
    return node


def build_schema() -> dict[str, Any]:
    _, schema = models_json_schema(MODELS, by_alias=True, ref_template="#/$defs/{model}")
    defs: dict[str, Any] = schema["$defs"]
    union = TypeAdapter(StreamLine).json_schema(by_alias=True, mode="serialization", ref_template="#/$defs/{model}")
    for name, definition in union.pop("$defs", {}).items():
        defs.setdefault(name, definition)
    defs["StreamLine"] = union
    return {"$schema": "https://json-schema.org/draft/2020-12/schema", "$defs": _strip_titles(defs)}


def main(argv: list[str]) -> int:
    if len(argv) != 2:
        print("usage: export_schema.py <output path>", file=sys.stderr)
        return 2
    Path(argv[1]).write_text(json.dumps(build_schema(), indent=2, sort_keys=True) + "\n", encoding="utf-8")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
