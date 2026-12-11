"""Request schemas shared by the proxy routes and ops."""

from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field
from pydantic.alias_generators import to_camel

Locale = Literal["us", "ca", "uk", "au", "fr", "de", "it", "es", "jp", "in", "br"]
Provider = Literal["amazon", "chirp", "librofm", "kobo"]
ErrorCode = Literal[
    "auth_expired", "throttled", "upstream_error", "bad_request", "unknown_op", "session_invalid", "disabled"
]


class CamelModel(BaseModel):
    """Base model: snake_case in Python, camelCase on the wire; either is accepted on input."""

    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True)


class OpArgs(CamelModel):
    """Base class for an op's `args` model. Unknown keys are rejected."""

    model_config = ConfigDict(extra="forbid")


class OpRequest(CamelModel):
    model_config = ConfigDict(extra="forbid")

    op: str
    v: int
    locale: Locale
    cursor: str | None = None
    args: dict[str, Any] = Field(default_factory=dict)
    tokens: dict[Provider, dict[str, Any]] = Field(default_factory=dict)
