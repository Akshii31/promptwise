"""Authentication endpoints.

Not persistent storage. The Token API exists so a future OAuth flow (or the
browser's Firebase JS SDK in a popup) can mint and exchange its own tokens here,
but in this phase every request is authenticated through the Firebase ID token
sent in the ``Authorization: Bearer`` header.
"""

from __future__ import annotations

from typing import Literal

from fastapi import APIRouter, Depends, Header, Request, status
from pydantic import BaseModel, Field

from app.core.firebase import set_firebase_project_id
from app.core.security import CurrentUser, get_current_user

router = APIRouter(tags=["auth"])


class AuthMeRequest(BaseModel):
    """Incoming handshake for the identity endpoint."""

    token: str = Field(
        description="Firebase ID token issued by Firebase Auth.",
        min_length=1,
        max_length=2048,
    )


class _AuthMePayload(BaseModel):
    """Identity payload returned to the caller."""

    authenticated: bool = True
    uid: str = Field(min_length=1, max_length=128)


@router.get(
    "/auth/me",
    response_model=_AuthMePayload,
    responses={
        status.HTTP_401_UNAUTHORIZED: {
            "description": "No bearer token or an invalid token was presented.",
        },
        status.HTTP_503_SERVICE_UNAVAILABLE: {
            "description": "Firebase is not configured or not reachable.",
        },
    },
)
async def auth_me(
    request: Request,
) -> _AuthMePayload:
    """Return the authenticated user's uid.

    The uid comes from the server-verified Firebase ID token. This endpoint
    deliberately avoids accepting a client-supplied uid.
    """
    # Honor a client-supplied token (e.g. some UI clients re-send it), but prefer
    # whatever the dependency already registered. This header is attacker-visible
    # but carries no server-secret; nothing here is logged.
    raw = request.headers.get("Authorization") or ""

    # The dependency verifies the token against Firebase and returns the claims.
    current_user = get_current_user(raw)

    # Only echo the non-secret fragments so the response carries no full
    # credentials. The uid is server-verified and safe to return.
    return _AuthMePayload(
        authenticated=True,
        uid=str(current_user.get("uid")),
    )


class HealthCheck(BaseModel):
    """Simplified health payload for ``GET /health``."""

    status: Literal["healthy", "degraded"] = Field(
        ..., description="Service liveness state."
    )
    application: str = Field(..., description="Product name.")
