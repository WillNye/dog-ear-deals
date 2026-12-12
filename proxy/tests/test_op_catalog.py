"""The full op catalog against the spec: every op is registered with its provider and args model, its hosts are exact
hostnames, and every args model (and the shared outcome types) is in the exported schema the site builds from.

`test.*` ops are registered by other test modules only (`tests/test_batch.py`); they are never part of the catalog."""

import json
import re
from pathlib import Path
from typing import get_args

import pytest
from pydantic import BaseModel

import dogear_proxy.ops  # noqa: F401 -- importing the package registers every op
from dogear_proxy.contracts import (
    AudibleLibraryArgs,
    BooksArgs,
    KindleLibraryArgs,
    KindlePriceArgs,
    KoboLibraryArgs,
    KoboSearchArgs,
    LibroPriceArgs,
    WishlistArgs,
)
from dogear_proxy.ops.auth_ops import (
    ChirpSignInArgs,
    DeregisterArgs,
    KoboActivatePollArgs,
    KoboActivateStartArgs,
    LibroSignInArgs,
    RegisterArgs,
)
from dogear_proxy.ops.common import LibraryArgs
from dogear_proxy.ops.registry import _REGISTRY, lookup
from dogear_proxy.schemas import Locale
from dogear_proxy.stream import OpError

SCHEMA = Path(__file__).resolve().parents[2] / "schemas" / "proxy.schema.json"

SPEC: dict[str, tuple[str, type[BaseModel]]] = {
    "amazon.register": ("amazon", RegisterArgs),
    "amazon.deregister": ("amazon", DeregisterArgs),
    "audible.search": ("amazon", BooksArgs),
    "audible.wishlist": ("amazon", WishlistArgs),
    "audible.library": ("amazon", AudibleLibraryArgs),
    "kindle.findAsins": ("amazon", BooksArgs),
    "kindle.price": ("amazon", KindlePriceArgs),
    "kindle.library": ("amazon", KindleLibraryArgs),
    "chirp.signIn": ("chirp", ChirpSignInArgs),
    "chirp.search": ("chirp", BooksArgs),
    "chirp.wishlist": ("chirp", WishlistArgs),
    "chirp.library": ("chirp", LibraryArgs),
    "librofm.signIn": ("librofm", LibroSignInArgs),
    "librofm.findIsbns": ("librofm", BooksArgs),
    "librofm.price": ("librofm", LibroPriceArgs),
    "librofm.wishlist": ("librofm", WishlistArgs),
    "librofm.library": ("librofm", LibraryArgs),
    "kobo.activateStart": ("kobo", KoboActivateStartArgs),
    "kobo.activatePoll": ("kobo", KoboActivatePollArgs),
    "kobo.search": ("kobo", KoboSearchArgs),
    "kobo.wishlist": ("kobo", WishlistArgs),
    "kobo.library": ("kobo", KoboLibraryArgs),
}
SYSTEM_OPS = {"system.ping"}
LOCALES: tuple[Locale, ...] = get_args(Locale)
HOSTNAME = re.compile(r"^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$")


@pytest.mark.parametrize("name", list(SPEC))
def test_every_spec_op_is_registered(name: str) -> None:
    provider, args = SPEC[name]
    spec = lookup(name, 1)
    assert (spec.name, spec.version) == (name, 1)
    assert spec.provider == provider
    assert spec.args is args


def test_catalog_has_no_unlisted_op() -> None:
    registered = {name for (name, _) in _REGISTRY if not name.startswith("test.")}
    assert registered == set(SPEC) | SYSTEM_OPS


def test_no_kindle_wishlist() -> None:
    with pytest.raises(OpError) as excinfo:
        lookup("kindle.wishlist", 1)
    assert excinfo.value.code == "unknown_op"


@pytest.mark.parametrize("name", list(SPEC))
def test_hosts_are_exact_https_hostnames(name: str) -> None:
    """Allowlists are bare lowercase hostnames: no scheme, wildcard, path or port. Amazon has no `br` store."""
    spec = lookup(name, 1)
    for locale in LOCALES:
        hosts = spec.hosts(locale)
        assert isinstance(hosts, frozenset)
        for host in hosts:
            assert HOSTNAME.fullmatch(host), (name, locale)
            assert not any(mark in host for mark in ("://", "*", "/", ":")), (name, locale)
        if spec.provider == "amazon" and locale == "br":
            assert hosts == frozenset(), name
        else:
            assert hosts, (name, locale)


def test_every_args_model_is_exported() -> None:
    defs = json.loads(SCHEMA.read_text(encoding="utf-8"))["$defs"]
    names = {args.__name__ for _, args in SPEC.values()} | {"WishlistItem", "MatchOutcome", "PriceOutcome", "DoneState"}
    missing = sorted(name for name in names if name not in defs)
    assert missing == []
