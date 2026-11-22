"""Firebase Admin SDK lazy initialization and ID token verification.

The Firebase Admin SDK is initialized here, only when ID tokens are first
verified, so the application still starts and serves requests without any Firebase
configuration. Credentials MUST NEVER be written to this file, checked into git, or
returned in API responses. The Firebase Admin SDK requires a service account JSON
(downloaded from the Firebase console) or the
``GOOGLE_APPLICATION_CREDENTIALS`` environment variable.
"""

from __future__ import annotations

import logging
import threading
from typing import Any

import firebase_admin
from firebase_admin import auth as firebase_admin_auth, credentials as firebase_credentials

from app.core.config import BACKEND_DIR, Settings

logger = logging.getLogger(__name__)


class FirebaseAuthError(RuntimeError):
    """Base class for all PromptWise authentication errors."""


class FirebaseConfigurationError(FirebaseAuthError):
    """Firebase is required but not configured correctly."""


class TokenVerificationError(FirebaseAuthError):
    """Raised when an ID token fails signature or claim validation."""


class TokenValidationFailure(TokenVerificationError):
    def __init__(self, *, expired: bool = False) -> None:
        super().__init__("Invalid authentication token.")
        self.expired = expired


class AuthUnavailableError(FirebaseAuthError):
    """Raised when the Firebase backend cannot be reached or is misconfigured."""


_appa_lock = threading.Lock()
_appa: firebase_admin.App | None = None


def _get_app(settings: Settings) -> firebase_admin.App:
    global _appa
    if _appa is not None:
        return _appa

    with _appa_lock:
        if _appa is not None:
            return _appa

        options: dict[str, Any] = {}
        if settings.firebase_project_id:
            options["projectId"] = settings.firebase_project_id

        credentials_file = settings.firebase_credentials_file
        if credentials_file:
            try:
                cred = firebase_credentials.Certificate(credentials_file)
            except (OSError, ValueError) as exc:
                raise FirebaseConfigurationError(
                    "Firebase service account credentials are not available."
                ) from exc
            _appa = firebase_admin.initialize_app(cred, options=options, name="promptwise-auth")
        else:
            _appa = firebase_admin.initialize_app(options=options, name="promptwise-auth")

        try:
            firebase_admin_auth.get_user("__non_existent__", app=_appa)
        except firebase_admin_auth.UserNotFoundError:
            pass
        except firebase_admin_auth.FirebaseError as exc:
            logger.warning("Firebase Admin initialization check failed: %s", type(exc).__name__)
            raise FirebaseConfigurationError(
                "Firebase is not configured correctly for authentication."
            ) from exc

    return _appa


def verify_id_token(token: str, settings: Settings) -> str:
    """Verify a Firebase ID token and return the verified ``uid``.

    ``token`` must be a Firebase ID token issued by the Firebase project named in
    ``settings``. Tokens from other projects, unsigned tokens, tokens issued to
    other users and expired tokens all fail verification. The caller never supplies
    the user ID; it always comes from the verified token claims.
    """
    if not token or not isinstance(token, str) or not token.strip():
        raise TokenVerificationError("Invalid authentication token.")

    token = token.strip()
    app = _get_app(settings)

    try:
        claims = firebase_admin_auth.verify_id_token(token, app=app, check_revoked=False)
    except firebase_admin_auth.ExpiredIdTokenError as exc:
        raise TokenValidationFailure(expired=True) from exc
    except (
        firebase_admin_auth.InvalidIdTokenError,
        firebase_admin_auth.RevokedIdTokenError,
        firebase_admin_auth.UserDisabledError,
    ) as exc:
        raise TokenValidationFailure() from exc
    except firebase_admin_auth.CertificateFetchError as exc:
        # The Firebase certificate endpoints could not be reached.
        raise AuthUnavailableError("Authentication service is temporarily unavailable.") from exc
    except (ValueError, firebase_admin_auth.FirebaseError) as exc:
        # Catch-all for malformed tokens and unexpected Admin SDK errors.
        logger.warning("Failed to verify Firebase ID token: %s", type(exc).__name__)
        raise AuthUnavailableError("Authentication service is temporarily unavailable.") from exc

    uid = claims.get("uid")
    if not isinstance(uid, str) or not uid:
        logger.warning("Firebase ID token contained no valid uid claim.")
        raise TokenValidationFailure()
    return uid


def reset_firebase_app() -> None:
    """Drop the cached Admin app. Used by tests only."""
    global _appa
    with _appa_lock:
        _appa = None
