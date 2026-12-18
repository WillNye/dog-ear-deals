"""Logging setup. The proxy never logs requests, bodies, args, tokens, passwords, cookies or URLs.

`log_op_failure` is the only op logging: op name, error code and upstream status.
"""

import json
import logging

_LOG = logging.getLogger("dogear_proxy")

_QUIET_LOGGERS = ("httpx", "httpcore")


def configure_logging() -> None:
    """Silence libraries that would log URLs (with query strings) and disable the uvicorn access log."""
    for name in _QUIET_LOGGERS:
        logging.getLogger(name).setLevel(logging.WARNING)
    logging.getLogger("uvicorn.access").disabled = True


def log_op_failure(op: str, code: str, upstream_status: int | None) -> None:
    _LOG.warning(json.dumps({"event": "op_failure", "op": op, "code": code, "upstreamStatus": upstream_status}))


def log_unhandled_error() -> None:
    """An exception escaped a route. Nothing about the request or the exception is logged."""
    _LOG.error(json.dumps({"event": "unhandled_error"}))


def log_cleanup_timeout(op: str) -> None:
    """A cancelled op handler did not stop within the cleanup timeout; its HttpClient was closed anyway."""
    _LOG.warning(json.dumps({"event": "cleanup_timeout", "op": op}))
