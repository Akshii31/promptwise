"""Authentication API: identity and session introspection endpoints."""

from __future__ import annotations

from fastapi import APIRouter, Depends, Request

from app.core.security import AuthenticatedUser, get_current_user
from app.schemas.auth import AuthMeResponse

router = APIRouter(prefix="/v1/auth", tags=["auth"])


@router.get(
    "/me",
    response_model=AuthMeResponse,
    summary="Return the authenticated user's identity.",
)
def get_me(request: Request, current_user: AuthenticatedUser = Depends(get_current_user)) -> AuthMeResponse:
    """Return the identity attached to the bearer token.

    ``GET /v1/auth/me`` never asks the client for a user ID. It verifies the
    ``Authorization: Bearer`` token against Firebase, and then answers with only the
    minimal identity payload above. The response intentionally contains no:
    - email, display name, photo URL or profile claims;
    - ID token, access token or any signing material;
    - history, prompts or any record of the user's activity.

    Callers that need the verified UID use this endpoint instead of trusting a value
    sent by the client. A missing or invalid token yields HTTP 401; a misconfigured
    or unreachable Firebase yields HTTP 503.
    """
    return AuthMeResponse(authenticated=True, uid=current_user.uid)
