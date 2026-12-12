"""Resume cursors are stored in the browser's backups: they hold positions and counters, never session data. The
suite-wide `cursors_carry_no_session_data` fixture (conftest) checks every checkpoint streamed by any test; these
tests pin the checker itself and run each cursor-emitting op kind once with tokens full of markers."""

import base64
import json

import pytest
import respx
from conftest import cursor_problems
from op_helpers import CHIRP_TOKENS, checkpoints, fixture, run_lines


def _cursor(obj: object) -> str:
    return base64.urlsafe_b64encode(json.dumps(obj).encode()).decode().rstrip("=")


def test_cursor_checker_accepts_positions_and_counters() -> None:
    assert cursor_problems(_cursor({"op": "x.library", "page": 3, "done": 100})) == []
    assert cursor_problems(_cursor({"op": "x.library", "token": "B0TEST0001:PAGE-TOKEN-2", "done": 50})) == []
    assert cursor_problems(_cursor({"op": "x.search", "index": 4, "args": "0123abcd", "state": {"paceMs": 500}})) == []


@pytest.mark.parametrize(
    "cursor",
    [
        {"op": "x", "page": 1, "done": 0, "tokens": {"accessToken": "t"}},
        {"op": "x", "token": "Atna|FAKE-OLD", "done": 0},
        {"op": "x", "token": "someone@example.com", "done": 0},
        {"op": "x", "index": 1, "args": "f", "state": {"cookie": "session-id=FAKE-SESSION-ID"}},
        {"op": "x", "index": 1, "args": "f", "state": {"token": 1, "auth": "Bearer x"}},
    ],
)
def test_cursor_checker_flags_session_data(cursor: dict[str, object]) -> None:
    assert cursor_problems(_cursor(cursor)) != []


@respx.mock
async def test_signed_in_batch_cursor_holds_no_tokens() -> None:
    """A batch op that sends a sign-in: its cursors carry positions, a fingerprint and integer state only. (Paged
    ops with every kind of fake token are covered by the suite-wide check, e.g. in `test_library_ops`.)"""
    respx.post("https://api.chirpbooks.com/api/graphql").respond(200, json=fixture("chirp", "search_page_1"))
    books = [{"key": f"k{n}", "title": "Dune", "authors": "X"} for n in range(3)]
    lines = await run_lines("chirp.search", "chirp", CHIRP_TOKENS, args={"books": books})
    cursors = checkpoints(lines)
    assert len(cursors) == 3
    decoded = [json.loads(base64.urlsafe_b64decode(c + "=" * (-len(c) % 4))) for c in cursors]
    assert all(set(d) == {"op", "index", "args", "state"} for d in decoded)
    assert all(cursor_problems(c) == [] for c in cursors)
    assert all(CHIRP_TOKENS["token"] not in json.dumps(d) for d in decoded)
