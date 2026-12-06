"""Prompt-optimization endpoint.

``POST /v1/optimize`` is the only way a prompt leaves the browser. The request
is authenticated with a Firebase Bearer token through a FastAPI dependency, the
body is validated by Pydantic, and the provider's structured output is validated
before it is returned.

Nothing here writes prompt text to a log, a file, or a response error.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Request, status

from app.api.errors import GLOBAL_QUOTA_EXCEEDED_CODE, QUOTA_EXCEEDED_CODE
from app.core.quota import current_period
from app.core.ratelimit import SlidingWindowLimiter
from app.core.security import CurrentUser
from app.schemas.optimize import OptimizationRequest, OptimizationResult
from app.services.optimization import (
    OptimizationService,
    OptimizationUnavailableError,
    OptimizationValidationError,
    build_optimization_service,
)

router = APIRouter(tags=["optimize"])

# A prompt is capped at MAX_INPUT_CHARS (4000 by default) in the editor. JSON escaping
# and the surrounding fields can multiply that several times over, so this ceiling is
# deliberately generous — it exists to reject abusive bodies before they are parsed
# into memory, not to duplicate the prompt limit.
MAX_REQUEST_BODY_BYTES = 1024 * 1024

_ERROR_RESPONSES = {
    status.HTTP_401_UNAUTHORIZED: {
        "description": "No bearer token or an invalid token was presented.",
        "content": {"application/json": {"schema": {"$ref": "#/components/schemas/ErrorEnvelope"}}},
    },
    status.HTTP_422_UNPROCESSABLE_CONTENT: {
        "description": "Validation failed (blank prompt, bad model/mode, or too long).",
        "content": {"application/json": {"schema": {"$ref": "#/components/schemas/ErrorEnvelope"}}},
    },
    status.HTTP_503_SERVICE_UNAVAILABLE: {
        "description": "The AI provider or the authentication service is unavailable.",
        "content": {"application/json": {"schema": {"$ref": "#/components/schemas/ErrorEnvelope"}}},
    },
    status.HTTP_429_TOO_MANY_REQUESTS: {
        "description": "Too many requests for this user; retry after the Retry-After delay.",
        "content": {"application/json": {"schema": {"$ref": "#/components/schemas/ErrorEnvelope"}}},
    },
}


class RateLimitedError(HTTPException):
    """Raised when a verified user exceeds their window.

    A dedicated exception rather than an inline response so the ``Retry-After`` header
    survives: the shared HTTP exception handler forwards headers, and the client uses
    that value to say how long to wait.
    """

    def __init__(self, retry_after: int) -> None:
        super().__init__(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="Too many optimization requests. Try again shortly.",
            headers={"Retry-After": str(retry_after)},
        )


def get_user_limiter(request: Request) -> SlidingWindowLimiter | None:
    """Per-user limiter from app state, or None when disabled by configuration."""
    limiter = getattr(request.app.state, "user_limiter", None)
    return limiter if getattr(limiter, "limit", 0) > 0 else None


async def enforce_user_rate_limit(
    request: Request,
    current_user: CurrentUser,
    limiter: SlidingWindowLimiter | None = Depends(get_user_limiter),
) -> None:
    """Count one request against the verified user's window.

    Declared after ``CurrentUser`` on purpose: FastAPI resolves these in order, so the
    key is always a server-verified uid. Keying on an unverified value would let a
    caller dodge the limit by inventing a new identity per request.
    """
    if limiter is None:
        return

    decision = limiter.check(f"user:{current_user['uid']}")
    if not decision.allowed:
        raise RateLimitedError(decision.retry_after)


def get_quota_store(request: Request):
    """Monthly quota store from app state, or None when quotas are disabled."""
    return getattr(request.app.state, "quota_store", None)


class QuotaExceededError(HTTPException):
    """Raised when a verified user has used their monthly allowance."""

    #: Distinguishes "out of monthly allowance" from "sending too fast" (both 429).
    error_code = QUOTA_EXCEEDED_CODE

    def __init__(self, limit: int, used: int, resets_at: str) -> None:
        super().__init__(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail=(
                f"Monthly limit of {limit} optimizations reached "
                f"({used} used). Resets at {resets_at}."
            ),
            headers={"Retry-After": "3600"},
        )


class GlobalQuotaExceededError(HTTPException):
    """Raised when the service-wide monthly ceiling is spent.

    Distinguished from the per-user case because the advice differs: retrying later in
    the month will not help a single user when the whole service is out of allowance.
    """

    error_code = GLOBAL_QUOTA_EXCEEDED_CODE

    def __init__(self, period: str) -> None:
        super().__init__(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail=(
                "The service has reached its monthly optimization capacity. "
                f"Resets at the start of the next month ({period})."
            ),
            headers={"Retry-After": "3600"},
        )


@dataclass
class QuotaReservation:
    """A consumed slot that the route must settle.

    Returned rather than hidden in app state so the refund is explicit at the call
    site: a reader of the route can see that a slot is given back on failure.
    """

    store: Any
    uid: str
    period: str
    _settled: bool = False

    def refund(self) -> None:
        """Return the slot. Idempotent, so a double call cannot corrupt the count."""
        if self._settled:
            return
        self._settled = True
        self.store.refund(self.uid, self.period)

    def confirm(self) -> None:
        """Mark the slot as spent. The work succeeded, so nothing is returned."""
        self._settled = True


def enforce_monthly_quota(
    request: Request,
    current_user: CurrentUser,
    store: Any = Depends(get_quota_store),
) -> QuotaReservation | None:
    """Reserve one monthly slot, or refuse the request.

    Reserved before the provider call rather than counted after it, so two
    concurrent requests cannot both slip past the last free slot.

    The route settles the reservation: ``confirm()`` on success, ``refund()`` on
    failure. That keeps the user from being charged for a rewrite that never
    arrived, while still making an over-quota request cost nothing.
    """
    if store is None:
        return None

    limit = request.app.state.settings.quota_monthly_limit
    global_limit = request.app.state.settings.quota_global_monthly_limit
    period = current_period()
    uid = str(current_user["uid"])

    status = store.consume(uid, limit, period, global_limit=global_limit)
    if not status.allowed:
        # A refused request consumed nothing, so there is no reservation to settle.
        # The global ceiling is reported separately because retrying will not help.
        if global_limit > 0 and store.total_used(period) >= global_limit:
            raise GlobalQuotaExceededError(period)
        raise QuotaExceededError(limit, status.used, status.resets_at)

    return QuotaReservation(store=store, uid=uid, period=period)


def get_optimization_service(request: Request) -> OptimizationService:
    """Provider dependency so tests can override it without touching app wiring."""
    return build_optimization_service(request.app.state.settings)


async def reject_oversized_body(request: Request) -> None:
    """Refuse an oversized body before FastAPI parses it.

    Kept as a dependency so the rule is visible in the route's signature, but the
    real enforcement is `BodySizeLimitMiddleware`: a dependency only runs once the
    body has already been read and parsed, which is too late to protect memory.
    This check is the cheap second line, and covers any future route that is wired
    into the app without the middleware path list being updated.
    """
    raw_length = request.headers.get("content-length")
    if raw_length is None:
        return

    try:
        length = int(raw_length)
    except ValueError:
        raise OptimizationValidationError("Content-Length is not a number.") from None

    if length > MAX_REQUEST_BODY_BYTES:
        raise OptimizationValidationError(
            f"Request body exceeds the {MAX_REQUEST_BODY_BYTES} byte limit."
        )


@router.post(
    "/v1/optimize",
    response_model=OptimizationResult,
    responses=_ERROR_RESPONSES,
    summary="Optimize a prompt",
    dependencies=[Depends(reject_oversized_body)],
)
async def optimize(
    body: OptimizationRequest,
    request: Request,
    current_user: CurrentUser,
    service: OptimizationService = Depends(get_optimization_service),
    _: None = Depends(enforce_user_rate_limit),
    reservation: QuotaReservation | None = Depends(enforce_monthly_quota),
) -> OptimizationResult:
    """Rewrite a prompt and return the provider's validated structured result.

    Order matters for privacy: the authentication dependency runs before field
    validation, so an unauthenticated request with a well-formed body is rejected
    without the prompt being used. FastAPI does parse the JSON syntax first, so a
    syntactically invalid body still returns 422 — that is the framework's behaviour,
    and the body is discarded either way.

    Cost control runs in two stages after authentication and before the provider
    call: the per-user rate limit, then the monthly quota. Neither costs provider
    tokens when it refuses.

    The user's uid is server-verified. Prompt text lives only in this request and
    the provider call; it is never stored, and never logged.
    """
    # FastAPI has already validated shape, blankness, and the literal model/mode.
    # The length cap comes from settings, so the editor limit and the API limit have
    # one source of truth.
    max_chars = request.app.state.settings.max_input_chars
    if len(body.prompt) > max_chars:
        # Checked before spending the slot: an over-length prompt never reached the
        # provider, so it must not count against the monthly quota.
        if reservation is not None:
            reservation.refund()
        raise OptimizationValidationError(
            f"prompt exceeds the {max_chars} character limit."
        )

    try:
        result = service.optimize(body)
    except (OptimizationValidationError, OptimizationUnavailableError):
        # The rewrite never happened, so the user must not be charged for it.
        if reservation is not None:
            reservation.refund()
        raise

    if reservation is not None:
        reservation.confirm()

    return result
