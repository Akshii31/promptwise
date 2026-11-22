"""Bearer token extraction and current-user dependency for FastAPI.

Every handler that touches a user's identity calls ``get_current_user``. It accepts
only ``Authorization: Bearer <Firebase ID token>``. Missing, malformed or wrong-schema
headers are rejected with 401 and a ``WWW-Authenticate: Bearer`` response header.
The user ID is always taken from the verified Firebase token; nothing the frontend
sends is trusted.
"""

from __future__ import annotations

import logging
from dataclasses import dataclass

from fastapi import Depends, HTTPException, Request, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

from app.core import firebase as firebase_core
from app.core.config import Settings

logger = logging.getLogger(__name__)

bearer_scheme = HTTPBearer(auto_error=False, scheme_name="Firebase ID token")


@dataclass(frozen=True, slots=True)
class AuthenticatedUser:
    """Identity constructed only from a verified Firebase ID token."""

    uid: str


def _build_unauthorized(detail: str, *, expired: bool = False) -> HTTPException:
    status_code = status.HTTP_401_UNAUTHORIZED
    headers = {"WWW-Authenticate": 'Bearer error="invalid_token"'}
    return HTTPException(status_code=status_code, detail=detail, headers=headers)


def get_current_user(
    request: Request,
    credentials: HTTPAuthorizationCredentials | None = Depends(bearer_scheme),
) -> AuthenticatedUser:
    """Return the authenticated user, or raise HTTP 401."""
    if credentials is None or credentials.scheme.lower() != "bearer":
        raise _build_unauthorized("Authentication required.")

    token = credentials.credentials
    try:
        uid = firebase_core.verify_id_token(token, Settings.get_settings())
    except firebase_core.TokenValidationFailure as exc:
        # Signature, audience, issuer or uid-claim failure.
        detail = "Invalid authentication token."
        if exc.expired:
            detail = "Authentication token has expired."
        raise _build_unauthorized(detail) from exc
    except firebase_core.AuthUnavailableError as exc:
        # Firebase service or certificate endpoint failure.
        logger.warning("Authentication backend unavailable: %s", type(exc).__name__)
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Authentication service is temporarily unavailable.",
        ) from exc
    except firebase_core.FirebaseConfigurationError as exc:
        logger.warning("Firebase authentication not configured: %s", type(exc).__name__)
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Authentication is not configured.",
        ) from exc
    except Exception as exc:  # pragma: no cover - unexpected errors must stay silent
        logger.warning("Unexpected authentication error: %s", type(exc).__name__)
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Authentication service is temporarily unavailable.",
        ) from exc

    return AuthenticatedUser(uid=uid)
