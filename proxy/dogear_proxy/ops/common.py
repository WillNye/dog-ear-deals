"""Helpers shared by the retailer ops: the cursor codec, resuming, token parsing and paged streaming.

A paged op emits an `item` per book and a `progress` line per page. After a page whose successor exists it emits a
`checkpoint`; the cursor is opaque base64url JSON naming the op, where the next page starts and how many items came
before it, and never holds a credential. Resuming from a checkpoint neither repeats nor skips items. When the op's
budget runs low it returns `done` with `state.more` right after a checkpoint, and the client resumes from it.
"""

import base64
import binascii
import json
import re
from collections.abc import Awaitable, Callable, Mapping
from typing import Any

from pydantic import BaseModel, ValidationError

from dogear_proxy.contracts import CURSOR_MAX_CHARS
from dogear_proxy.retailers import LibraryPage
from dogear_proxy.schemas import OpArgs
from dogear_proxy.stream import CheckpointLine, DoneLine, ItemLine, OpContext, OpError, OutOfBudget, ProgressLine


class LibraryArgs(OpArgs):
    """Library ops without incremental args take none."""


_CURSOR_CHARS = re.compile(r"[A-Za-z0-9_-]+")


def _invalid_cursor() -> OpError:
    return OpError("bad_request", "invalid cursor")


def b64_json_encode(obj: dict[str, Any]) -> str:
    """Compact JSON as unpadded base64url. A cursor longer than `CURSOR_MAX_CHARS` is never handed out, since
    resuming from it would be rejected: that is an internal error."""
    raw = json.dumps(obj, separators=(",", ":")).encode()
    cursor = base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")
    if len(cursor) > CURSOR_MAX_CHARS:
        raise OpError("upstream_error", "internal error")
    return cursor


def b64_json_decode(cursor: str) -> dict[str, Any]:
    """The JSON object in a cursor. Anything else (too long, other characters, bad base64, not JSON, not an object)
    is `bad_request` "invalid cursor"."""
    if len(cursor) > CURSOR_MAX_CHARS or not _CURSOR_CHARS.fullmatch(cursor):
        raise _invalid_cursor()
    try:
        data = json.loads(base64.urlsafe_b64decode(cursor + "=" * (-len(cursor) % 4)))
    except (ValueError, binascii.Error):  # UnicodeDecodeError and JSONDecodeError are ValueErrors
        raise _invalid_cursor() from None
    if not isinstance(data, dict):
        raise _invalid_cursor()
    return data


def _is_int(value: object) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


def encode_cursor(op_name: str, position: int | str, done: int, state: Mapping[str, int] | None = None) -> str:
    """A paged op's cursor. `state` (small integers, such as `paceMs`) is left out when empty."""
    key = "page" if isinstance(position, int) else "token"
    return b64_json_encode({"op": op_name, key: position, "done": done, **({"state": dict(state)} if state else {})})


def decode_cursor(cursor: str, op_name: str, key: str) -> tuple[object, int, dict[str, int]]:
    """(position under `key`, items before it, state) from a paged op's cursor."""
    data = b64_json_decode(cursor)
    if set(data) - {"state"} != {"op", key, "done"} or data["op"] != op_name:
        raise _invalid_cursor()
    done, state = data["done"], data.get("state", {})
    if not _is_int(done) or done < 0:
        raise _invalid_cursor()
    if not isinstance(state, dict) or not all(_is_int(v) for v in state.values()):
        raise _invalid_cursor()
    return data[key], done, state


def resume_page_state(cursor: str | None, op_name: str, first: int = 1) -> tuple[int, int, dict[str, int]]:
    """(page, items before it, the cursor's state); a fresh run starts at page `first`."""
    if cursor is None:
        return first, 0, {}
    page, done, state = decode_cursor(cursor, op_name, "page")
    if isinstance(page, bool) or not isinstance(page, int) or page < first:
        raise _invalid_cursor()
    return page, done, state


def resume_page(cursor: str | None, op_name: str, first: int = 1) -> tuple[int, int]:
    """(page, items before it); a fresh run starts at page `first`."""
    page, done, _ = resume_page_state(cursor, op_name, first)
    return page, done


def resume_token_state(cursor: str | None, op_name: str) -> tuple[str, int, dict[str, int]]:
    """(upstream token, items before it, the cursor's state); a fresh run starts with the empty token."""
    if cursor is None:
        return "", 0, {}
    token, done, state = decode_cursor(cursor, op_name, "token")
    if not isinstance(token, str) or not token:
        raise _invalid_cursor()
    return token, done, state


def resume_token(cursor: str | None, op_name: str) -> tuple[str, int]:
    """(upstream token, items before it); a fresh run starts with the empty token."""
    token, done, _ = resume_token_state(cursor, op_name)
    return token, done


def parse_tokens[T: BaseModel](model: type[T], tokens: dict[str, Any] | None) -> T:
    if tokens is None:
        raise OpError("bad_request", "tokens required")
    try:
        return model.model_validate(tokens)
    except ValidationError:  # never echo: the error would carry the token values
        raise OpError("bad_request", "invalid tokens") from None


async def stream_pages[P: (int, str)](
    ctx: OpContext,
    op_name: str,
    start: tuple[P, int],
    fetch: Callable[[P], Awaitable[LibraryPage[P]]],
    final_state: Callable[[P], dict[str, Any]] | None = None,
    cursor_state: Callable[[], Mapping[str, int]] | None = None,
) -> DoneLine:
    """Fetch pages from `start` until the last one, emitting items, progress and checkpoints. `final_state` builds
    `done.state` from the position after the last page; `cursor_state` is the state each checkpoint carries (read it
    back with `resume_token_state`). A fetch that raises `OutOfBudget` ends the call with `done` + `more` after the
    last checkpoint."""
    position, done = start
    while True:
        try:
            page = await fetch(position)
        except OutOfBudget:
            return DoneLine(state={"more": True})
        for item in page.items:
            await ctx.emit(ItemLine(data=item.model_dump(by_alias=True)))
        done += len(page.items)
        await ctx.emit(ProgressLine(done=done, total=page.total))
        position = page.next
        if not page.more:
            return DoneLine(state=final_state(position) if final_state else None)
        # Only now is every item of the page out, so resuming here neither repeats nor skips one.
        state = cursor_state() if cursor_state else None
        await ctx.emit(CheckpointLine(cursor=encode_cursor(op_name, position, done, state)))
        if ctx.should_yield():
            return DoneLine(state={"more": True})
