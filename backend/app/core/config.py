"""Environment-based configuration for the PromptWise API.

Every value can be overridden with an environment variable, and an optional
``backend/.env`` file is loaded for local development. Secrets are never
hardcoded here; future provider keys belong in the environment only.
"""

from __future__ import annotations

import os
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path
from typing import Literal, cast
from urllib.parse import urlsplit

from dotenv import load_dotenv

BACKEND_DIR = Path(__file__).resolve().parents[2]

# Loaded once at import time so ``uvicorn app.main:app`` honors backend/.env.
load_dotenv(BACKEND_DIR / ".env")

Environment = Literal["development", "test", "staging", "production"]

VALID_ENVIRONMENTS: tuple[Environment, ...] = (
    "development",
    "test",
    "staging",
    "production",
)

VALID_LOG_LEVELS = ("DEBUG", "INFO", "WARNING", "ERROR", "CRITICAL")

# Any unpacked/installed Chrome extension shares this ID format. Development only:
# pin the exact ID with CORS_ALLOWED_ORIGINS or CORS_ALLOWED_ORIGIN_REGEX when needed.
DEFAULT_EXTENSION_ORIGIN_REGEX = r"^chrome-extension://[a-p]{32}$"

DEFAULT_HOST = "127.0.0.1"
DEFAULT_PORT = 8000


class ConfigurationError(ValueError):
    """Raised when the environment configuration is invalid."""


def _read_env(name: str) -> str | None:
    value = os.getenv(name)
    if value is None:
        return None
    stripped = value.strip()
    return stripped or None


def _read_environment() -> Environment:
    raw = _read_env("PROMPTWISE_ENV") or "development"
    value = raw.lower()
    if value not in VALID_ENVIRONMENTS:
        allowed = ", ".join(VALID_ENVIRONMENTS)
        raise ConfigurationError(
            f"Invalid PROMPTWISE_ENV '{raw}'. Expected one of: {allowed}."
        )
    return cast(Environment, value)


def _validate_origin(origin: str) -> str:
    if origin == "*" or "*" in origin:
        raise ConfigurationError(
            "CORS origins must be explicit; wildcard origins are not allowed."
        )

    parsed = urlsplit(origin)
    if not parsed.scheme or not parsed.netloc:
        raise ConfigurationError(f"Invalid CORS origin '{origin}'; expected scheme://host[:port].")
    if parsed.scheme not in {"http", "https", "chrome-extension"}:
        raise ConfigurationError(
            f"Unsupported CORS origin scheme '{parsed.scheme}' in '{origin}'."
        )
    if parsed.path not in {"", "/"} or parsed.query or parsed.fragment:
        raise ConfigurationError(
            f"Invalid CORS origin '{origin}'; paths, queries, and fragments are not allowed."
        )
    return f"{parsed.scheme}://{parsed.netloc}"


def _read_origins() -> tuple[str, ...]:
    raw = _read_env("CORS_ALLOWED_ORIGINS")
    if raw is None:
        # No browser origin is trusted by default; the extension may still be
        # allowed through CORS_ALLOWED_ORIGIN_REGEX below.
        return ()

    origins: list[str] = []
    for candidate in raw.split(","):
        origin = candidate.strip()
        if not origin:
            continue
        validated = _validate_origin(origin)
        if validated not in origins:
            origins.append(validated)
    return tuple(origins)


def _read_origin_regex(environment: Environment) -> str | None:
    raw = _read_env("CORS_ALLOWED_ORIGIN_REGEX")
    if raw is not None:
        return raw
    if environment in {"development", "test"}:
        return DEFAULT_EXTENSION_ORIGIN_REGEX
    return None


def _read_int(name: str, default: int, minimum: int, maximum: int) -> int:
    raw = _read_env(name)
    if raw is None:
        return default
    try:
        value = int(raw)
    except ValueError as error:
        raise ConfigurationError(f"{name} must be an integer, got '{raw}'.") from error
    if not minimum <= value <= maximum:
        raise ConfigurationError(f"{name} must be between {minimum} and {maximum}, got {value}.")
    return value


def _read_bool(name: str, default: bool) -> bool:
    raw = _read_env(name)
    if raw is None:
        return default
    value = raw.lower()
    if value in {"1", "true", "yes", "on"}:
        return True
    if value in {"0", "false", "no", "off"}:
        return False
    raise ConfigurationError(f"{name} must be a boolean, got '{raw}'.")


def _read_choice(name: str, default: str, allowed: tuple[str, ...]) -> str:
    """An environment value restricted to a fixed set of strings."""
    raw = _read_env(name)
    if raw is None:
        return default
    value = raw.lower()
    if value not in allowed:
        raise ConfigurationError(
            f"{name} must be one of: {', '.join(allowed)}; got '{raw}'."
        )
    return value


def _read_log_level() -> str:
    raw = _read_env("LOG_LEVEL") or "INFO"
    value = raw.upper()
    if value not in VALID_LOG_LEVELS:
        allowed = ", ".join(VALID_LOG_LEVELS)
        raise ConfigurationError(f"Invalid LOG_LEVEL '{raw}'. Expected one of: {allowed}.")
    return value


@dataclass(frozen=True, slots=True)
class Settings:
    """Immutable runtime configuration."""

    app_name: str
    service_name: str
    version: str
    environment: Environment
    host: str
    port: int
    allowed_origins: tuple[str, ...]
    allowed_origin_regex: str | None
    log_level: str
    docs_enabled: bool
    openai_api_key: str = ""
    openai_model: str = "gpt-4o-mini"
    openai_timeout_seconds: int = 30
    openai_max_output_tokens: int = 2000
    max_input_chars: int = 4000
    max_output_chars: int = 40000
    # Rate limits. Per-user is the one that protects the paid provider call; per-IP
    # stops an unauthenticated flood before authentication runs. Setting either limit
    # to 0 disables that check.
    rate_limit_per_user: int = 20
    rate_limit_per_user_window: int = 60
    rate_limit_per_ip: int = 60
    rate_limit_per_ip_window: int = 60
    # Monthly quota. Separate from the rate limit: the rate limit stops a burst, the
    # quota stops a slow drip from becoming a large bill. 0 disables the check.
    quota_backend: str = "memory"
    quota_monthly_limit: int = 1000
    # Service-wide ceiling across every user for the period. This caps the total bill
    # even if individual allowances would permit more. 0 disables the global cap.
    quota_global_monthly_limit: int = 0
    quota_db_path: str = "quota.db"

    @classmethod
    def from_env(cls) -> "Settings":
        environment = _read_environment()

        return cls(
            app_name=_read_env("APP_NAME") or "PromptWise API",
            service_name="PromptWise",
            version="1.0.0",
            environment=environment,
            host=_read_env("BACKEND_HOST") or DEFAULT_HOST,
            port=_read_int("BACKEND_PORT", DEFAULT_PORT, 1, 65535),
            allowed_origins=_read_origins(),
            allowed_origin_regex=_read_origin_regex(environment),
            log_level=_read_log_level(),
            docs_enabled=_read_bool("DOCS_ENABLED", environment != "production"),

            openai_api_key=_read_env("OPENAI_API_KEY") or "",
            openai_model=_read_env("OPENAI_MODEL") or "gpt-4o-mini",
            openai_timeout_seconds=_read_int("OPENAI_TIMEOUT_SECONDS", 30, 1, 300),
            openai_max_output_tokens=_read_int("OPENAI_MAX_OUTPUT_TOKENS", 2000, 1, 100000),
            max_input_chars=_read_int("MAX_INPUT_CHARS", 4000, 1, 100000),
            max_output_chars=_read_int("MAX_OUTPUT_CHARS", 40000, 1, 200000),
            rate_limit_per_user=_read_int("RATE_LIMIT_PER_USER", 20, 0, 100000),
            rate_limit_per_user_window=_read_int("RATE_LIMIT_PER_USER_WINDOW", 60, 1, 86400),
            rate_limit_per_ip=_read_int("RATE_LIMIT_PER_IP", 60, 0, 100000),
            rate_limit_per_ip_window=_read_int("RATE_LIMIT_PER_IP_WINDOW", 60, 1, 86400),
            quota_backend=_read_choice("QUOTA_BACKEND", "memory", ("memory", "sqlite")),
            quota_monthly_limit=_read_int("QUOTA_MONTHLY_LIMIT", 1000, 0, 10_000_000),
            quota_global_monthly_limit=_read_int(
                "QUOTA_GLOBAL_MONTHLY_LIMIT", 0, 0, 100_000_000
            ),
            quota_db_path=_read_env("QUOTA_DB_PATH") or "quota.db",
        )


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    """Return the cached settings instance; tests clear the cache when overriding env vars."""
    return Settings.from_env()


def validate_provider_config(settings: Settings) -> None:
    """Check the optimization provider is usable at startup.

    The provider key lives on the backend only, never in the browser. In
    production a missing key is a deploy-time error; in development and test it
    stays a warning so the UI can be exercised without a paid key.
    """
    if settings.environment in {"test", "development"}:
        return
    if not settings.openai_api_key:
        raise ConfigurationError(
            "OPENAI_API_KEY must be set for the optimization endpoint."
        )
    if not settings.openai_model:
        raise ConfigurationError("OPENAI_MODEL must be set for the optimization endpoint.")

