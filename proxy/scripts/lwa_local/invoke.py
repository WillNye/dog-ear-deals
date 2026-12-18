"""Invoke the local function (check_streaming.sh) and judge the tap's log.

Usage (from proxy/):
    uv run python scripts/lwa_local/invoke.py invoke <emulator url>
    uv run python scripts/lwa_local/invoke.py verify <tap log>

`invoke` sends a Function URL (payload 2.0) event for `system.ping` (5 items, 1.5 s apart) with a session signed by
the local HMAC key, and prints each chunk the emulator returns with its time. `verify` exits 1 unless the tap saw a
streaming response whose item lines left the function one per chunk, about the ping delay apart.
"""

import itertools
import json
import re
import sys
import time
from pathlib import Path

import httpx

from dogear_proxy.session import issue_session

ITEMS = 5
DELAY_MS = 1500
INVOCATIONS_PATH = "/2015-03-31/functions/function/invocations"
LOCAL_HMAC_KEY = b"local-test-hmac-key"  # as local_entry.py
_CHUNK = re.compile(r"^\[tap +([0-9.]+)s\] response chunk \d+ bytes, items=(\d+)$")


def event() -> dict[str, object]:
    token, _ = issue_session(LOCAL_HMAC_KEY, time.time())
    body = {"op": "system.ping", "v": 1, "locale": "us", "args": {"count": ITEMS, "delayMs": DELAY_MS}}
    http = {"method": "POST", "path": "/v1/op", "protocol": "HTTP/1.1", "sourceIp": "127.0.0.1", "userAgent": "local"}
    return {
        "version": "2.0",
        "routeKey": "$default",
        "rawPath": "/v1/op",
        "rawQueryString": "",
        "headers": {"content-type": "application/json", "x-dogear-session": token, "host": "local.lambda-url.on.aws"},
        "requestContext": {
            "accountId": "anonymous",
            "apiId": "local",
            "domainName": "local.lambda-url.on.aws",
            "domainPrefix": "local",
            "requestId": "local-1",
            "routeKey": "$default",
            "stage": "$default",
            "time": "01/Jan/2000:00:00:00 +0000",
            "timeEpoch": int(time.time() * 1000),
            "http": http,
        },
        "body": json.dumps(body),
        "isBase64Encoded": False,
    }


def invoke(base_url: str) -> int:
    payload = event()
    for _ in range(30):  # the emulator takes a moment to listen
        try:
            start = time.monotonic()
            with httpx.stream("POST", base_url + INVOCATIONS_PATH, json=payload, timeout=60) as resp:
                print("status", resp.status_code)
                for chunk in resp.iter_raw():
                    text = chunk.replace(b"\x00", b"\\0").decode("utf-8", "replace")
                    print(f"{time.monotonic() - start:6.2f}s {len(chunk):5d} bytes  {text}")
                return 0 if resp.status_code == 200 else 1
        except httpx.TransportError:
            time.sleep(1)
    print("the emulator did not answer", file=sys.stderr)
    return 1


def verify(log_path: Path) -> int:
    text = log_path.read_text(encoding="utf-8")
    if "response starts (streaming)" not in text:
        print("FAIL: the adapter did not send a streaming response")
        return 1
    chunks = [(float(m[1]), int(m[2])) for line in text.splitlines() if (m := _CHUNK.match(line)) and int(m[2])]
    times = [at for at, _ in chunks]
    gaps = [later - earlier for earlier, later in itertools.pairwise(times)]
    if [count for _, count in chunks] != [1] * ITEMS or min(gaps, default=0) < DELAY_MS / 1000 * 0.6:
        print(f"FAIL: item chunks {chunks} (want {ITEMS} chunks of one item, about {DELAY_MS} ms apart)")
        return 1
    print(f"OK: {ITEMS} item lines left the function one per chunk, {min(gaps):.2f}-{max(gaps):.2f} s apart")
    return 0


if __name__ == "__main__":
    command, argument = sys.argv[1], sys.argv[2]
    sys.exit(invoke(argument) if command == "invoke" else verify(Path(argument)))
