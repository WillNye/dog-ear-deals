"""Named-op registry. Ops register with `@op(...)`; `/v1/op` resolves them with `lookup`."""

from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Any, TypeVar

from pydantic import BaseModel

from dogear_proxy.schemas import Locale, Provider
from dogear_proxy.stream import DoneLine, OpContext, OpError

Handler = Callable[[Any, dict[str, Any] | None, OpContext, str | None], Awaitable[DoneLine | None]]
"""`async def h(args, tokens, ctx, cursor) -> DoneLine | None`; returning None means `DoneLine()`."""

H = TypeVar("H", bound=Handler)


@dataclass(frozen=True)
class OpSpec:
    name: str
    version: int
    args: type[BaseModel]
    provider: Provider | None
    hosts: Callable[[Locale], frozenset[str]]
    handler: Handler


_REGISTRY: dict[tuple[str, int], OpSpec] = {}


def op(
    name: str,
    *,
    version: int,
    args: type[BaseModel],
    provider: Provider | None,
    hosts: Callable[[Locale], frozenset[str]],
) -> Callable[[H], H]:
    """Register the decorated handler as op `name` at `version`."""

    def register(handler: H) -> H:
        key = (name, version)
        if key in _REGISTRY:
            raise ValueError(f"op {name} v{version} is already registered")
        _REGISTRY[key] = OpSpec(name=name, version=version, args=args, provider=provider, hosts=hosts, handler=handler)
        return handler

    return register


def lookup(name: str, v: int) -> OpSpec:
    """Resolve an op. The current version and the one before it are served; anything else is `unknown_op`."""
    versions = [version for (registered, version) in _REGISTRY if registered == name]
    spec = _REGISTRY.get((name, v))
    if spec is None or v < max(versions) - 1:
        raise OpError("unknown_op", "unknown op")
    return spec
