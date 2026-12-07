"""Run the API locally with host and port taken from the environment.

Usage (from ``backend/``, virtual environment active)::

    python -m app            # production-style single process
    python -m app --reload   # development reloader
    python -m app check_env  # check required environment variables
"""

import sys

import uvicorn

from app.core.config import get_settings


def check_env() -> None:
    """Report which required environment variables are present or missing.

Names only (never values). Exits with code 0 if all present, 1 if any missing.
"""
    import os
    from app.core.config import _read_env, Settings

    missing: list[str] = []

    # Core runtime vars - check raw env vars, not Settings defaults
    raw_app_name = _read_env("APP_NAME")
    if not raw_app_name:
        missing.append("APP_NAME")
    raw_environment = _read_env("PROMPTWISE_ENV")
    if not raw_environment:
        missing.append("PROMPTWISE_ENV")
    raw_host = _read_env("BACKEND_HOST")
    if not raw_host:
        missing.append("BACKEND_HOST")
    raw_port = _read_env("BACKEND_PORT")
    if not raw_port:
        missing.append("BACKEND_PORT")
    raw_log_level = _read_env("LOG_LEVEL")
    if not raw_log_level:
        missing.append("LOG_LEVEL")

    # OpenAI provider (required in production/staging)
    if raw_environment and raw_environment.lower() in {"production", "staging"}:
        raw_openai_key = _read_env("OPENAI_API_KEY")
        if not raw_openai_key:
            missing.append("OPENAI_API_KEY")
        raw_openai_model = _read_env("OPENAI_MODEL")
        if not raw_openai_model:
            missing.append("OPENAI_MODEL")

    # Quota backend. sqlite is recommended for production.
    raw_quota_backend = _read_env("QUOTA_BACKEND")
    if raw_quota_backend and raw_quota_backend not in {"memory", "sqlite"}:
        missing.append("QUOTA_BACKEND")

    # Rate limits (optional but good to check)
    raw_rate_user = _read_env("RATE_LIMIT_PER_USER")
    if not raw_rate_user:
        missing.append("RATE_LIMIT_PER_USER")
    raw_rate_ip = _read_env("RATE_LIMIT_PER_IP")
    if not raw_rate_ip:
        missing.append("RATE_LIMIT_PER_IP")

    # CORS origins (optional but should be set for production)
    if raw_environment and raw_environment.lower() in {"production", "staging"} and not _read_env("CORS_ALLOWED_ORIGINS"):
        missing.append("CORS_ALLOWED_ORIGINS")

    if missing:
        print("Missing required environment variables:")
        for name in sorted(missing):
            print(f"  - {name}")
        sys.exit(1)
    else:
        print("All required environment variables are present.")
        sys.exit(0)


def main() -> None:
    if "check_env" in sys.argv:
        check_env()
        return

    settings = get_settings()
    uvicorn.run(
        "app.main:app",
        host=settings.host,
        port=settings.port,
        reload="--reload" in sys.argv[1:],
        log_level=settings.log_level.lower(),
    )


if __name__ == "__main__":
    main()
