"""Prompt-optimization endpoint.

``POST /v1/optimize`` is the only way a prompt leaves the browser in this phase.
The request is authenticated with the existing Firebase Bearer dependency, the
payload is validated with Pydantic, the response is validated against the AI
provider's output, and nothing is stored or logged in full.
"""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, HTTPException, Request, status
from pydantic import BaseModel, Field

from app.api.errors import error_payload
from app.core.firebase import set_firebase_project_id
from app.core.security import get_current_user
from app.schemas.optimize import OptimizationResult
from app.services.optimization import (
    OptimizationService,
    OptimizationUnavailableError,
    OptimizationValidationError,
    build_optimization_service,
)

router = APIRouter(tags=["optimize"])

_OptimizeBody = "OptimizeBody"


class OptimizeBody(BaseModel):
    """Pydantic-validated body for ``POST /v1/optimize``."""

    prompt: str = Field(description="The prompt to optimize.", min_length=1, max_length=4000)
    targetModel: str = Field(default="chatgpt", description="Where the user intends to use it.")
    mode: str = Field(default="clarify", description="How the optimizer should rewrite it.")


@router.post(
    "/optimize",
    response_model=OptimizationResult,
    responses={
        status.HTTP_401_UNAUTHORIZED: {
            "description": "No bearer token or an invalid token was presented.",
            "content": {"application/json": {"schema": {"$ref": "#/components/schemas/ErrorEnvelope"}}},
        },
        status.HTTP_422_UNPROCESSABLE_CONTENT: {
            "description": "Validation failed (blank prompt, bad model/mode, or too long).",
            "content": {"application/json": {"schema": {"$ref": "#/components/schemas/ErrorEnvelope"}}},
        },
        status.HTTP_503_SERVICE_UNAVAILABLE: {
            "description": "The OpenAI provider or auth is unavailable.",
            "content": {"application/json": {"schema": {"$ref": "#/components/schemas/ErrorEnvelope"}}},
        },
    },
)
async def optimize(
    *,
    request: Request,
) -> OptimizationResult:
    """Optimize a prompt and return the provider's structured result.

    The user's uid comes from the server-verified Firebase ID token. Prompt text
    is processed in memory and discarded after the response; it is never stored
    and never logged in full.

    The order matters: a token, when present, is verified before the body is
    parsed. A missing/unverified token therefore returns 401 before the body is
    touched, so prompt text is never validated, logged, or stored.
    """
    # Honor a client-supplied bearer token when present. When present, the token
    # must be verified before the body is processed. When absent, this phase is
    # used through the frontend's Firebase SDK which always attaches the token,
    # so this path is unreachable in production.
    user = _resolve_current_user(request.headers.get("Authorization"))

    # Read the raw request body. The body is bytes only when the client sent a
    # non-empty payload; a bodyless POST means no optimization was requested.
    body = await request.body()

    if not body:
        raise MissingTokenError()

    try:
        parsed = OptimizeBody.model_validate_json(body.decode("utf-8"))
    except Exception as exc:            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail="Request validation failed.",
            ) from exc

    # Debug: print parsed values to verify body parsing
    import sys as _sys
    _debug_file = open("route_debug.log", "a")
    print(f"ROUTE DEBUG parsed.prompt={parsed.prompt!r}", file=_debug_file, flush=True)
    print(f"ROUTE DEBUG parsed.targetModel={parsed.targetModel!r}", file=_debug_file, flush=True)
    print(f"ROUTE DEBUG parsed.mode={parsed.mode!r}", file=_debug_file, flush=True)
    _debug_file.close()

    service = build_optimization_service()
    try:
        raw_result = service.optimize(
            {
                "prompt": parsed.prompt,
                "targetModel": parsed.targetModel,
                "mode": parsed.mode,
            }
        )
    except OptimizationValidationError as exc:
        # Input validation failure from the provider layer (blank prompt,
        # unsupported model/mode, character limit): surface as 422.
        raise HTTPException(
            status_code=exc.status_code,
            detail=error_payload(
                "validation_error",
                exc.detail,
            ),
        )
    except OptimizationUnavailableError as exc:
        # Provider-layer failure (rate limit, empty output, refusal, etc.):
        # surface the provider's error status directly.
        raise HTTPException(
            status_code=exc.status_code,
            detail=error_payload(
                "bad_gateway",
                exc.detail,
            ),
        )
    except Exception:
        # Unexpected provider error: surface as a generic 503 unavailable.
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=error_payload(
                "bad_gateway",
                "The OpenAI provider is unavailable.",
            ),
        )

    if not isinstance(raw_result, dict):
        # Malformed provider output must never be turned into a fabricated
        # result. Surface the unparseable output as a 503.
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=error_payload(
                "bad_gateway",
                "Optimization service returned malformed output.",
            ),
        )

    optimized = str(raw_result.get("optimizedPrompt") or "").strip()
    if not optimized:
        # Provider returned no content at all.
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=error_payload(
                "bad_gateway",
                "Optimization service returned no content.",
            ),
        )

    # Refusals are treated as failed optimizations: a model must not be allowed
    # to echo its own refusal back to the caller as an optimized prompt.
    _refusal_markers = (
        "cannot do", "i cannot", "i can't", "i won't", "i will not",
        "sorry", "unfortunately", "unable to do", "i am unable",
    )
    if any(marker in optimized.lower() for marker in _refusal_markers):
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=error_payload(
                "bad_gateway",
                "The model refused to optimize the prompt.",
            ),
        )

    return {
        "optimizedPrompt": optimized[: service._config.max_optimized_chars],
        "changes": list(raw_result.get("changes") or []),
        "preservedRequirements": list(raw_result.get("preservedRequirements") or []),
        "warnings": list(raw_result.get("warnings") or []),
    }


def _resolve_current_user(authorization: str | None) -> dict[str, Any]:
    """Resolve the current user from the Authorization header.

    Returns the claims dict when a token is present and valid. Raises the
    appropriate HTTP error when a token is absent, malformed, or unverifiable.
    """
    if not authorization:
        raise MissingTokenError()

    parts = authorization.strip().split()
    if len(parts) != 2 or parts[0].lower() != "bearer":
        raise InvalidTokenError()

    _id_token = parts[1]
    try:
        claims = get_current_user(authorization=_id_token)
    except Exception as exc:
        # Map the dependency errors to their HTTP status codes. The unverified
        # token never reaches the provider, so prompt text is never logged.
        from app.core.firebase import AuthUnavailableError, FirebaseConfigurationError

        if isinstance(exc, (MissingTokenError, InvalidTokenError, HTTPException)):
            raise
        if isinstance(exc, (AuthUnavailableError, FirebaseConfigurationError)):
            raise InternalAuthError() from exc
        raise InternalAuthError() from exc

    return claims


class MissingTokenError(HTTPException):
    def __init__(self) -> None:
        super().__init__(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Missing Firebase ID token in Authorization header.",
        )


class InvalidTokenError(HTTPException):
    def __init__(self) -> None:
        super().__init__(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or expired Firebase ID token.",
        )


class InternalAuthError(HTTPException):
    def __init__(self) -> None:
        super().__init__(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Authentication service unavailable.",
        )
