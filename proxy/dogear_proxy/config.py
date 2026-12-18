"""Settings read from the environment."""

import os
from collections.abc import Mapping
from dataclasses import dataclass


def _csv(value: str) -> tuple[str, ...]:
    return tuple(part.strip() for part in value.split(",") if part.strip())


@dataclass(frozen=True)
class Settings:
    allowed_origins: tuple[str, ...] = ("https://willnye.github.io", "http://localhost:5173")
    ssm_hmac_param: str = "/dogear/prod/session-hmac-key"
    ssm_turnstile_secret_param: str = "/dogear/prod/turnstile-secret"
    ssm_disabled_param: str = "/dogear/prod/proxy-disabled"
    turnstile_hostnames: tuple[str, ...] = ("willnye.github.io", "localhost")

    @classmethod
    def from_env(cls, env: Mapping[str, str] | None = None) -> "Settings":
        """Build settings from `env` (default `os.environ`); unset variables keep the defaults above."""
        env = os.environ if env is None else env
        defaults = cls()
        return cls(
            allowed_origins=_csv(env["ALLOWED_ORIGINS"]) if "ALLOWED_ORIGINS" in env else defaults.allowed_origins,
            ssm_hmac_param=env.get("SSM_HMAC_PARAM", defaults.ssm_hmac_param),
            ssm_turnstile_secret_param=env.get("SSM_TURNSTILE_SECRET_PARAM", defaults.ssm_turnstile_secret_param),
            ssm_disabled_param=env.get("SSM_DISABLED_PARAM", defaults.ssm_disabled_param),
            turnstile_hostnames=(
                _csv(env["TURNSTILE_HOSTNAMES"]) if "TURNSTILE_HOSTNAMES" in env else defaults.turnstile_hostnames
            ),
        )
