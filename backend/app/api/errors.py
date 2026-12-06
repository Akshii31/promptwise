"""Consistent JSON error responses for the PromptWise API.

Every error uses the same envelope::

    {"error": {"code": "...", "message": "...", "details": [...]}}

Validation details are rebuilt from location/message/type only, so a request body
(which may contain a prompt) is never echoed back in an error response.
"""

from __future__ import annotations

import logging
from typing import Any

from fastapi import FastAPI, Request, status
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field
from starlette.exceptions import HTTPException as StarletteHTTPException

logger = logging.getLogger(__name__)

HTTP_ERROR_CODES: dict[int, str] = {
    400: "bad_request",
    401: "unauthorized",
    403: "forbidden",
    404: "not_found",
    405: "method_not_allowed",
    409: "conflict",
    413: "payload_too_large",
    415: "unsupported_media_type",
    422: "validation_error",
    429: "rate_limited",
    500: "internal_error",
    502: "bad_gateway",
    503: "service_unavailable",
}

#: 429 bodies that mean something more specific than "slow down". The route attaches
#: these to its exceptions so the client can tell a monthly allowance from a burst limit.
QUOTA_EXCEEDED_CODE = "quota_exceeded"
GLOBAL_QUOTA_EXCEEDED_CODE = "global_quota_exceeded"


class ErrorDetail(BaseModel):
    """One machine-readable validation detail. Never contains the submitted value."""

    location: list[str] = Field(default_factory=list)
    message: str
    type: str


class ErrorBody(BaseModel):
    """The inner error object."""

    code: str
    message: str
    details: list[ErrorDetail] | None = None


class ErrorEnvelope(BaseModel):
    """The single error shape every endpoint returns."""

    error: ErrorBody


def error_payload(
    code: str,
    message: str,
    details: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Build the shared error envelope."""
    error: dict[str, Any] = {"code": code, "message": message}
    if details:
        error["details"] = details
    return {"error": error}


def register_exception_handlers(app: FastAPI) -> None:
    """Attach handlers that normalize framework and unexpected errors."""

    @app.exception_handler(StarletteHTTPException)
    async def handle_http_exception(
        request: Request,
        exc: StarletteHTTPException,
    ) -> JSONResponse:
        # An exception may carry a more specific code than its status implies, so
        # "out of quota" is distinguishable from "sending too fast" — both are 429.
        code = getattr(exc, "error_code", None) or HTTP_ERROR_CODES.get(
            exc.status_code, "http_error"
        )
        message = exc.detail if isinstance(exc.detail, str) else "Request failed."
        headers = getattr(exc, "headers", None)
        return JSONResponse(
            status_code=exc.status_code,
            content=error_payload(code, message),
            headers=headers,
        )

    @app.exception_handler(RequestValidationError)
    async def handle_validation_error(
        request: Request,
        exc: RequestValidationError,
    ) -> JSONResponse:
        details = [
            {
                "location": [str(part) for part in error.get("loc", ())],
                "message": str(error.get("msg", "Invalid value.")),
                "type": str(error.get("type", "value_error")),
            }
            for error in exc.errors()
        ]
        return JSONResponse(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            content=error_payload(
                "validation_error",
                "Request validation failed.",
                details,
            ),
        )

    @app.exception_handler(Exception)
    async def handle_unexpected_error(request: Request, exc: Exception) -> JSONResponse:
        # Method and path only: request bodies and query values are never logged.
        logger.exception("Unhandled error for %s %s", request.method, request.url.path)
        return JSONResponse(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            content=error_payload("internal_error", "An unexpected error occurred."),
        )
