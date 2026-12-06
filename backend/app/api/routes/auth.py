"""Authentication endpoints.

``GET /v1/auth/me`` confirms that a bearer token verifies server-side and returns
the server-verified uid. It accepts no client-supplied uid, and the token is never
echoed back or logged.
"""

from __future__ import annotations

from fastapi import APIRouter, status

from app.core.security import CurrentUser
from app.schemas.auth import AuthMeResponse

router = APIRouter(tags=["auth"])


@router.get(
    "/v1/auth/me",
    response_model=AuthMeResponse,
    responses={
        status.HTTP_401_UNAUTHORIZED: {
            "description": "No bearer token or an invalid token was presented.",
        },
        status.HTTP_503_SERVICE_UNAVAILABLE: {
            "description": "Firebase is not configured or not reachable.",
        },
    },
)
async def auth_me(current_user: CurrentUser) -> AuthMeResponse:
    """Return the authenticated user's server-verified uid."""
    return AuthMeResponse(authenticated=True, uid=str(current_user["uid"]))
