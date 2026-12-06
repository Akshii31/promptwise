"""Firebase Admin support: initialisation and server-side ID-token verification.

Credentials come exclusively from the environment. The service-account JSON never
ships in the extension and never enters version control.

This module holds no user data and no prompt content. It is not a database: no
Firestore client is created, because PromptWise does not store prompts.

Supported credential sources, in order:
1. ``FIREBASE_CREDENTIALS_FILE`` / ``GOOGLE_APPLICATION_CREDENTIALS`` pointing at a
   service-account JSON file;
2. Application Default Credentials, when only ``FIREBASE_PROJECT_ID`` is set.
"""

from __future__ import annotations

import logging
import os
from pathlib import Path
from typing import Any

import firebase_admin
from firebase_admin import auth as firebase_auth
from firebase_admin import credentials
from firebase_admin.auth import verify_id_token as _verify_id_token
from firebase_admin.exceptions import FirebaseError as FirebaseSDKError
from google.auth.exceptions import GoogleAuthError

logger = logging.getLogger(__name__)

_APP_NAME = "promptwise"
_firebase_app: Any = None
_firebase_auth: Any = None
_default_project_id: str | None = None
_initialized: bool = False


class FirebaseConfigurationError(ValueError):
    """Raised when required Firebase configuration is missing or unreadable."""


class TokenValidationFailure(ValueError):
    """Raised when an ID token is missing, malformed, expired, or invalid."""


class AuthUnavailableError(ConnectionError):
    """Raised when the Firebase Admin SDK cannot be initialised or reached."""


_CREDENTIAL_KEYS = ("FIREBASE_CREDENTIALS_FILE", "GOOGLE_APPLICATION_CREDENTIALS")


def _read_env(name: str) -> str | None:
    value = os.getenv(name)
    if value is None:
        return None
    stripped = value.strip()
    return stripped or None


def set_firebase_project_id(project_id: str) -> str | None:
    """Override the project ID used to initialise the Admin SDK. Returns the previous value."""
    global _default_project_id
    previous = _default_project_id
    _default_project_id = project_id
    return previous


def get_firebase_project_id() -> str:
    if _default_project_id:
        return _default_project_id
    project = _read_env("FIREBASE_PROJECT_ID")
    if not project:
        raise FirebaseConfigurationError(
            "FIREBASE_PROJECT_ID is not set. Point it at your Firebase project in "
            "backend/.env or the deployment environment."
        )
    return project


def firebase_configured() -> bool:
    """True when there is enough configuration to attempt Admin SDK initialisation."""
    return bool(
        _read_env("FIREBASE_PROJECT_ID")
        or any(_read_env(key) for key in _CREDENTIAL_KEYS)
    )


def _credential_file() -> Path | None:
    for key in _CREDENTIAL_KEYS:
        raw = _read_env(key)
        if raw:
            return Path(raw).expanduser()
    return None


def _initialize() -> None:
    global _firebase_app, _firebase_auth, _initialized
    if _initialized:
        return

    if not firebase_configured():
        logger.warning("Firebase is not configured; the Admin SDK was not initialised.")
        _initialized = True
        return

    credential = None
    path = _credential_file()
    if path is not None:
        if not path.is_file():
            raise FirebaseConfigurationError(
                f"Firebase credential file not found at '{path}'."
            )
        credential = credentials.Certificate(str(path))

    try:
        options: dict[str, str] = {}
        project_id = _read_env("FIREBASE_PROJECT_ID") or _default_project_id
        if project_id:
            options["projectId"] = project_id
        _firebase_app = firebase_admin.initialize_app(
            credential,
            options=options or None,
            name=_APP_NAME,
        )
    except Exception as exc:
        raise AuthUnavailableError("Firebase authentication is unavailable.") from exc

    _firebase_auth = firebase_auth
    _initialized = True


def get_app() -> Any:
    _initialize()
    if _firebase_app is None:
        raise FirebaseConfigurationError("Firebase is not configured.")
    return _firebase_app


def get_auth() -> Any:
    _initialize()
    if _firebase_auth is None:
        raise AuthUnavailableError("Firebase authentication is unavailable.")
    return _firebase_auth


def verify_id_token(id_token: str | None) -> dict:
    """Verify a Firebase ID token server-side and return its decoded claims.

    The Admin SDK's decoder returns a dict that includes ``uid``.

    Raises:
        TokenValidationFailure: the token is missing, malformed, expired, or invalid.
        AuthUnavailableError: Firebase cannot be reached or is not configured.
    """
    if not id_token:
        raise TokenValidationFailure("Missing Firebase ID token.")

    app = get_app()  # raises AuthUnavailableError / FirebaseConfigurationError

    try:
        decoded = _verify_id_token(id_token, app=app)
    except (ValueError, FirebaseSDKError) as exc:
        # ValueError covers InvalidIdTokenError / ExpiredIdTokenError, which derive
        # from ValueError in the Admin SDK.
        logger.warning("Firebase ID token verification failed.")
        raise TokenValidationFailure("Invalid or expired Firebase ID token.") from exc
    except GoogleAuthError as exc:
        logger.warning("Firebase ID token verification failed: credentials unavailable.")
        raise AuthUnavailableError("Authentication service unavailable.") from exc

    if not isinstance(decoded, dict):
        raise TokenValidationFailure("Firebase ID token claims are unavailable.")
    return decoded


def reset_firebase_app() -> None:
    """Drop the cached app. Used on shutdown and between tests."""
    global _firebase_app, _firebase_auth, _initialized
    if _firebase_app is not None:
        try:
            firebase_admin.delete_app(_firebase_app)
        except Exception:  # pragma: no cover - best effort cleanup
            pass
    _firebase_app = None
    _firebase_auth = None
    _initialized = False
