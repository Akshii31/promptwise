"""PromptWise FastAPI application factory and request wiring."""

from __future__ import annotations

from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.responses import JSONResponse
from starlette.middleware.cors import CORSMiddleware

from app.api.errors import add_exception_handlers
from app.api.routes import health
from app.api.routes.auth import router as auth_router
from app.core import logging as logging_config
from app.core.config import Settings

logging_config.configure()


def _create_app() -> FastAPI:
    settings = Settings.get_settings()

    app = FastAPI(title="PromptWise API", version="0.1.0")

    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origins,
        allow_methods=["GET", "POST", "PUT", "DELETE", "OPTIONS"],
        allow_headers=["*"],
        expose_headers=["WWW-Authenticate"],
        allow_credentials=False,
    )

    app.add_exception_handler(ValueError, _value_error_to_json)
    app.add_exception_handler(TypeError, _value_error_to_json)

    add_exception_handlers(app)

    app.include_router(health.router)
    app.include_router(auth_router)

    return app


def _value_error_to_json(request: Request, exc: ValueError) -> JSONResponse:  # pragma: no cover - starlette wiring
    """Map programming errors (typos, missing bodies, ...) to a JSON error envelope."""
    return JSONResponse(
        status_code=status.HTTP_400_BAD_REQUEST,
        content={"error": {"code": "bad_request", "message": str(exc)}},
    )


def create_app() -> FastAPI:
    """Application factory used by ``uvicorn`` and the tests."""
    return _create_app()
