"""PromptWise API application.

Run locally from ``backend/`` with::

    python -m app --reload

Prompt text is processed in memory only. It is never stored by this application
and never written to a log.
"""

from __future__ import annotations

import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.api.errors import register_exception_handlers
from app.api.middleware import BodySizeLimitMiddleware, IpRateLimitMiddleware
from app.api.routes import auth, health, optimize
from app.api.routes.optimize import MAX_REQUEST_BODY_BYTES
from app.core.config import (
    ConfigurationError,
    Settings,
    get_settings,
    validate_provider_config,
)
from app.core.firebase import reset_firebase_app
from app.core.logging import configure_logging
from app.core.quota import build_quota_store
from app.core.ratelimit import SlidingWindowLimiter

logger = logging.getLogger(__name__)

ALLOWED_METHODS = ["GET", "POST", "OPTIONS"]
ALLOWED_HEADERS = ["Authorization", "Content-Type"]


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    settings: Settings = app.state.settings

    # Production must not boot into a state where every optimization 503s.
    # Development and test only warn, so the UI and suite run without a paid key.
    if settings.environment in {"production", "staging"}:
        validate_provider_config(settings)
    else:
        try:
            validate_provider_config(settings)
        except ConfigurationError as exc:
            logger.warning("Optimization provider not configured: %s", exc)

    logger.info(
        "Starting %s %s (%s environment)",
        settings.app_name,
        settings.version,
        settings.environment,
    )

    # A monthly quota that resets on restart does not cap a month. Say so loudly
    # rather than letting the deployment believe it is protected.
    if (
        settings.environment in {"production", "staging"}
        and settings.quota_monthly_limit > 0
        and settings.quota_backend != "sqlite"
    ):
        logger.warning(
            "Monthly quota uses the in-memory backend in %s: counters reset on "
            "restart and are not shared between workers. Set QUOTA_BACKEND=sqlite.",
            settings.environment,
        )

    try:
        yield
    finally:
        reset_firebase_app()
        logger.info("Stopping %s", settings.app_name)


def create_app(settings: Settings | None = None) -> FastAPI:
    """Build the application. Tests inject explicit settings."""
    resolved = settings or get_settings()
    configure_logging(resolved.log_level)

    application = FastAPI(
        title=resolved.app_name,
        version=resolved.version,
        description=(
            "PromptWise prompt optimization API. Prompts are processed in memory "
            "and are never stored."
        ),
        docs_url="/docs" if resolved.docs_enabled else None,
        redoc_url="/redoc" if resolved.docs_enabled else None,
        openapi_url="/openapi.json" if resolved.docs_enabled else None,
        lifespan=lifespan,
    )
    application.state.settings = resolved

    # Rate limiters live on app state so both the route dependency and the middleware
    # resolve the same instance, and tests can reset them between cases.
    #
    # A limit of 0 disables that check, in which case no limiter is created at all —
    # rather than a limiter that always allows, which would look active in state.
    #
    # In-memory: the limit is per process. See app/core/ratelimit.py for what that
    # does and does not guarantee.
    application.state.user_limiter = (
        SlidingWindowLimiter(
            limit=resolved.rate_limit_per_user,
            window_seconds=resolved.rate_limit_per_user_window,
        )
        if resolved.rate_limit_per_user > 0
        else None
    )
    application.state.ip_limiter = (
        SlidingWindowLimiter(
            limit=resolved.rate_limit_per_ip,
            window_seconds=resolved.rate_limit_per_ip_window,
        )
        if resolved.rate_limit_per_ip > 0
        else None
    )

    # Monthly quota. None when disabled, so the dependency can skip entirely.
    application.state.quota_store = (
        build_quota_store(resolved.quota_backend, resolved.quota_db_path)
        if resolved.quota_monthly_limit > 0
        else None
    )

    # Rate limits are held per process, so N workers multiply every configured limit by
    # N. That is not obvious from the config, so say it when it matters.
    if (
        resolved.environment in {"production", "staging"}
        and (resolved.rate_limit_per_user > 0 or resolved.rate_limit_per_ip > 0)
    ):
        logger.warning(
            "Rate limiting is per process in %s: every worker keeps its own counters, "
            "so N workers roughly multiply the configured limits by N. Run a single "
            "worker or move the limiter to a shared store.",
            resolved.environment,
        )

    # Reject an oversized body at the ASGI layer, before routing or parsing.
    # Added before CORS because Starlette prepends: CORS therefore wraps this
    # middleware, so even the 413 carries the CORS headers the extension needs to
    # read it as a real response instead of a network failure.
    application.add_middleware(
        BodySizeLimitMiddleware,
        max_bytes=MAX_REQUEST_BODY_BYTES,
    )

    # Same reasoning as the body limit: rejecting a flood before routing means an
    # unauthenticated client cannot make token verification work on every request.
    if resolved.rate_limit_per_ip > 0:
        application.add_middleware(
            IpRateLimitMiddleware,
            limiter=application.state.ip_limiter,
        )
    application.add_middleware(
        CORSMiddleware,
        allow_origins=list(resolved.allowed_origins),
        allow_origin_regex=resolved.allowed_origin_regex,
        allow_credentials=False,
        allow_methods=ALLOWED_METHODS,
        allow_headers=ALLOWED_HEADERS,
        max_age=600,
    )

    register_exception_handlers(application)
    application.include_router(auth.router)
    application.include_router(health.router)
    application.include_router(optimize.router)

    return application


app = create_app()
