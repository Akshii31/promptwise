"""Authentication dependency for PromptWise.

Every protected endpoint requires a valid Firebase ID token presented in the
``Authorization: Bearer <token>`` header. The token is verified with the
server-side Firebase Admin SDK, so the uid and other claims have not been
trusted from anything the browser sent.
"""

from __future__ import annotations

import logging
from typing import Annotated

from fastapi import Depends, Header, HTTPException, status

from app.core.firebase import (
    AuthUnavailableError,
    FirebaseConfigurationError,
    TokenValidationFailure,
    get_auth,
    get_firebase_project_id,
    verify_id_token,
)

logger = logging.getLogger(__name__)

_SCHEME = "Bearer"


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


class AuthError(HTTPException):
    def __init__(self, status_code: int, message: str) -> None:
        super().__init__(status_code=status_code, detail=message)


def get_current_user(
    authorization: Annotated[
        str | None,
        Header(
            alias="Authorization",
            description="Bearer Firebase ID token issued by Firebase Auth.",
        ),
    ] = None,
) -> dict:
    """Return the authenticated user as a dict of claims.

    Raises a 401 when the token is absent, expired, malformed, or not issued by
    Firebase for this project. The returned claims are the server-verified
    result of a Firebase Admin SDK signature check.
    """
    if not authorization:
        raise MissingTokenError()

    parts = authorization.strip().split()
    if len(parts) != 2 or parts[0].lower() != _SCHEME.lower():
        raise InvalidTokenError()

    _id_token = parts[1]
    try:
        claims = verify_id_token(_id_token)
    except TokenValidationFailure as exc:
        logger.warning("Authentication failed: %s", exc)
        raise InvalidTokenError() from exc
    except AuthUnavailableError as exc:
        logger.error("Authentication service unavailable: %s", exc)
        raise AuthError(
            status.HTTP_503_SERVICE_UNAVAILABLE,
            "Authentication service unavailable.",
        ) from exc
    except AuthUnavailableError as exc:
        logger.error("Authentication service unavailable: %s", exc)
        raise AuthError(
            status.HTTP_503_SERVICE_UNAVAILABLE,
            "Authentication service unavailable.",
        ) from exc
    except Exception as exc:  # pragma: no cover - defensive, never logged in detail
        logger.error("Unexpected authentication error: %s", type(exc).__name__)
        raise AuthError(
            status.HTTP_500_INTERNAL_SERVER_ERROR,
            "Authentication verification failed.",
        ) from exc

    uid = claims.get("uid")
    if not uid:
        raise InvalidTokenError()

    return {
        "uid": uid,
        "email": claims.get("email"),
        "name": claims.get("name"),
        "picture": claims.get("picture"),
        "federated_identity": claims.get("federated_identity"),
        "firebase_project_id": get_firebase_project_id(),
        "aud": claims.get("aud"),
        "iss": claims.get("iss"),
        "auth_time": claims.get("auth_time"),
        "exp": claims.get("exp"),
        "iat": claims.get("iat"),
        "token_used": _id_token,
    }


CurrentUser = Annotated[dict, Depends(get_current_user)]


def get_current_project_id(current_user: CurrentUser) -> str:
    """Resolve the Firebase project the user's token was issued for."""
    return str(current_user.get("firebase_project_id") or get_firebase_project_id())
