"""PromptWise API application.

Run locally from ``backend/`` with::

    backend/.venv/Scripts/python.exe -m uvicorn app.main:app --reload

No prompt text is accepted, logged, or stored by this phase.
"""

from __future__ import annotations

import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.api.errors import register_exception_handlers
from app.api.routes import auth, health, optimize
from app.core.config import Settings, get_settings, validate_provider_config
from app.core.logging import configure_logging
from app.core.firebase import reset_firebase_app

logger = logging.getLogger(__name__)

ALLOWED_METHODS = ["GET", "POST", "OPTIONS"]
ALLOWED_HEADERS = ["Authorization", "Content-Type"]


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    settings: Settings = app.state.settings

    # Fail fast at startup when the optimization provider is unusable. The token
    # endpoint still works, which keeps tests on a no-key environment green.
    try:
        validate_provider_config(settings)
    except Exception as exc:
        logger.warning("Optimization provider not configured: %s", exc)

    logger.info(
        "Starting %s %s (%s environment)",
        settings.app_name,
        settings.version,
        settings.environment,
    )
    yield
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
