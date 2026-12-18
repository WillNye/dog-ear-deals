"""Ops. Importing this package registers every op module with the registry."""

from dogear_proxy.ops import audible_ops, auth_ops, chirp_ops, kindle_ops, kobo_ops, librofm_ops, system

__all__ = ["audible_ops", "auth_ops", "chirp_ops", "kindle_ops", "kobo_ops", "librofm_ops", "system"]
