"""Firebase backend support.

Admin SDK initialization and ID-token verification. Credentials come exclusively
from the environment (FIREBASE_PROJECT_ID, FIREBASE_CREDENTIALS_FILE,
GOOGLE_APPLICATION_CREDENTIALS); the service-account JSON never ships in the
extension or in version control.
"""

from __future__ import annotations

import logging
import os
from pathlib import Path
from typing import Any, Literal, Optional

import firebase_admin
from firebase_admin import credentials, firestore, initialize_app
from firebase_admin.auth import (
    verify_id_token as _verify_id_token,
    UserRecord,
)
from firebase_admin.firestore import Client as FirestoreClient
from firebase_admin.exceptions import (
    FirebaseError as FirebaseSDKError,
)
from google.auth.exceptions import DefaultCredentialsError, GoogleAuthError

logger = logging.getLogger(__name__)

_firebase_app: Any = None
_firebase_auth: Any = None
_firestore: FirestoreClient = None
_default_project_id: Optional[str] = None
_initialized: bool = False


class FirebaseConfigurationError(ValueError):
    """Raised when a required Firebase environment variable is missing or unreadable."""


class TokenValidationFailure(ValueError):
    """Raised when an ID token is missing, malformed, expired, or invalid."""


class AuthUnavailableError(ConnectionError):
    """Raised when the Admin SDK cannot be reached."""


_CONFIG_KEYS = (
    "FIREBASE_PROJECT_ID",
    "FIREBASE_CREDENTIALS_FILE",
    "GOOGLE_APPLICATION_CREDENTIALS",
)


def get_firebase_project_id() -> str:
    if _default_project_id is not None:
        return _default_project_id
    project = _read_env("FIREBASE_PROJECT_ID")
    if not project:
        raise FirebaseConfigurationError(
            "FIREBASE_PROJECT_ID is not set. Point it at your Firebase project "
            "in backend/.env or the deployment environment."
        )
    return _default_project_id or (set_firebase_project_id(project) or project)


def set_firebase_project_id(project_id: str) -> str | None:
    """Override the project ID used to initialise the Admin SDK."""
    global _default_project_id
    previous = _default_project_id
    _default_project_id = project_id
    return previous


def _read_env(name: str) -> str | None:
    value = os.getenv(name)
    if value is None:
        return None
    stripped = value.strip()
    return stripped or None


def firebase_configured() -> bool:
    return all(_read_env(key) for key in _CONFIG_KEYS)


def _credential_file() -> Path | None:
    for key in ("FIREBASE_CREDENTIALS_FILE", "GOOGLE_APPLICATION_CREDENTIALS"):
        raw = _read_env(key)
        if raw:
            return Path(raw).expanduser()
    return None


def _resolve_options():
    explicit = _read_env("FIREBASE_OPTIONS_FILE")
    if explicit:
        path = Path(explicit).expanduser()
        if path.is_file():
            return (firebase_admin._options.FromFile(path),)

    env_vars = {}
    for key in (
        "FIREBASE_API_KEY",
        "FIREBASE_APP_ID",
        "FIREBASE_MESSAGING_SENDER_ID",
        "FIREBASE_DATABASE_URL",
        "FIREBASE_STORAGE_BUCKET",
    ):
        value = _read_env(key)
        if value:
            env_vars[key] = value

    if env_vars:
        return (firebase_admin._options.FromEnviron(**env_vars),)

    project_id = _read_env("FIREBASE_PROJECT_ID")
    if project_id:
        return (firebase_admin._options.FromProjectId(project_id),)

    return ()


def _initialize() -> None:
    global _firebase_app, _firebase_auth, _firestore, _initialized
    if _initialized:
        return

    if not firebase_configured():
        logger.warning("Firebase credentials are not configured; skipping Admin SDK init.")
        _initialized = True
        return

    try:
        options_ = _resolve_options()
        app = initialize_app(options=options_)
        _firebase_app = app
        _firebase_auth = firebase_admin.auth
        _firestore = firebase_admin.firestore.client()
    except Exception as exc:
        if isinstance(exc, (DefaultCredentialsError, GoogleAuthError)):
            raise AuthUnavailableError("Firebase credentials are unavailable.") from exc
        raise AuthUnavailableError("Firebase authentication is unavailable.") from exc

    _initialized = True


def get_app() -> Any:
    _initialize()
    if _firebase_app is None:
        raise FirebaseConfigurationError("Firebase is not configured.")
    return _firebase_app


def get_auth() -> Any:
    _initialize()
    if _firebase_auth is None:
        raise AuthUnavailableError("Firebase auth client is unavailable.")
    return _firebase_auth


def get_firestore() -> FirestoreClient:
    _initialize()
    if _firestore is None:
        raise AuthUnavailableError("Firestore client is unavailable.")
    return _firestore


def verify_id_token(id_token: str | None, audience: str | None = None) -> dict:
    """Verify a Firebase ID token server-side and return its claims."""
    if not id_token:
        raise TokenValidationFailure("Missing Firebase ID token.")

    auth = get_auth()
    try:
        decoded = _verify_id_token(id_token, audience=audience)
        claims = decoded if isinstance(decoded, dict) else getattr(decoded, "claims", {})
        if not isinstance(claims, dict):
            raise TokenValidationFailure("Firebase ID token claims are unavailable.")
        return claims
    except FirebaseSDKError as exc:
        logger.warning("Firebase ID token verification failed: %s", exc)
        raise TokenValidationFailure("Invalid or expired Firebase ID token.") from exc
    except (FirebaseConfigurationError, GoogleAuthError) as exc:
        logger.warning("Firebase ID token verification failed: %s", exc)
        raise AuthUnavailableError("Authentication service unavailable.") from exc


def reset_firebase_app() -> None:
    global _firebase_app, _firebase_auth, _firestore, _initialized
    _firebase_app = None
    _firebase_auth = None
    _firestore = None
    _initialized = False
