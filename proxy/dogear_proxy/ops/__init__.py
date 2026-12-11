"""Ops. Importing this package registers every op module with the registry."""

from dogear_proxy.ops import auth_ops, library_ops, system

__all__ = ["auth_ops", "library_ops", "system"]
