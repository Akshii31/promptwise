"""JSON error envelope and FastAPI exception handlers for PromptWise."""

from __future__ import annotations

import logging
from typing import Any, Callable

from fastapi import FastAPI, HTTPException, Request
from starlette.requests import ClientDisconnect, Request
from starlette.responses import JSONResponse
from starlette.status import HTTP_400_BAD_REQUEST, HTTP_401_UNAUTHORIZED, HTTP_404_NOT_FOUND

logger = logging.getLogger(__name__)


class PromptWiseError(Exception):
    """Base class for business errors that render as the JSON error envelope."""


def _make_error_response(
    status_code: int, code: str, message: str, *, details: dict[str, Any] | None = None
) -> JSONResponse:
    payload: dict[str, Any] = {"error": {"code": code, "message": message}}
    if details:
        payload["error"]["details"] = details
    return JSONResponse(status_code=status_code, content=payload)


def add_exception_handlers(app: FastAPI) -> None:
    """Register handlers for the HTTP statuses used by the API."""

    async def not_found(request: Request, exc: HTTPException) -> JSONResponse:
        return _make_error_response(HTTP_404_NOT_FOUND, "not_found", str(exc.detail))

    async def unauthorized(request: Request, exc: HTTPException) -> JSONResponse:
        return _make_error_response(
            HTTP_401_UNAUTHORIZED, "unauthorized", str(exc.detail), details=None
        )

    async def bad_request(request: Request, exc: HTTPException) -> JSONResponse:
        return _make_error_response(HTTP_400_BAD_REQUEST, "bad_request", str(exc.detail))

    async def client_disconnected(request: Request, exc: ClientDisconnect) -> JSONResponse:
        return _make_error_response(HTTP_400_BAD_REQUEST, "bad_request", "Request was aborted.")

    app.exception_handler(HTTP_404_NOT_FOUND)(not_found)
    app.exception_handler(HTTP_401_UNAUTHORIZED)(unauthorized)
    app.exception_handler(HTTP_400_BAD_REQUEST)(bad_request)
    app.exception_handler(ClientDisconnect)(client_disconnected)


def _log_and_reply(logger: logging.Logger, exc: Exception) -> JSONResponse:
    logger.warning("Unexpected error (%s): %s", type(exc).__name__, exc)
    return _make_error_response(HTTP_400_BAD_REQUEST, "internal_error", "Internal server error.")
