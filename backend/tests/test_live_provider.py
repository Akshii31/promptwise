"""Opt-in tests that talk to real Firebase and OpenAI.

Everything else in this suite is mocked. These tests exist so the mocked path can be
checked against the real thing before a release, and they are skipped unless you ask for
them explicitly. They cost money (a real OpenAI call) and need real credentials.

Run them with:

    $env:PROMPTWISE_LIVE = "1"
    $env:OPENAI_API_KEY = "sk-..."
    $env:FIREBASE_PROJECT_ID = "your-project"
    $env:FIREBASE_CREDENTIALS_FILE = "C:\\path\\to\\service-account.json"
    python -m pytest -m live -v

Two capabilities are gated separately by credentials: the Firebase check needs a project
and a service-account file, and the provider call needs `OPENAI_API_KEY` and spends real
money. Nothing runs without `PROMPTWISE_LIVE=1`.

The rest of the suite strips credentials from the environment before every test, so the
values are captured at import time and put back for these tests only.
"""

from __future__ import annotations

import os
from typing import Iterator

import pytest
from fastapi.testclient import TestClient

from app.core.config import Settings
from app.core.firebase import reset_firebase_app
from app.main import create_app

pytestmark = pytest.mark.live

_LIVE_ENV_KEYS = (
    "PROMPTWISE_LIVE",
    "PROMPTWISE_ENV",
    "OPENAI_API_KEY",
    "OPENAI_MODEL",
    "FIREBASE_PROJECT_ID",
    "FIREBASE_CREDENTIALS_FILE",
    "GOOGLE_APPLICATION_CREDENTIALS",
)

# Captured before any fixture runs.
_SNAPSHOT: dict[str, str] = {
    key: value for key, value in ((k, os.getenv(k)) for k in _LIVE_ENV_KEYS) if value
}


def _live() -> bool:
    return _SNAPSHOT.get("PROMPTWISE_LIVE") == "1"


def _firebase_ready() -> bool:
    return bool(
        _SNAPSHOT.get("FIREBASE_PROJECT_ID")
        and (
            _SNAPSHOT.get("FIREBASE_CREDENTIALS_FILE")
            or _SNAPSHOT.get("GOOGLE_APPLICATION_CREDENTIALS")
        )
    )


requires_firebase = pytest.mark.skipif(
    not (_live() and _firebase_ready()),
    reason="set PROMPTWISE_LIVE=1 plus FIREBASE_PROJECT_ID and a credential file",
)

requires_openai = pytest.mark.skipif(
    not (_live() and _SNAPSHOT.get("OPENAI_API_KEY")),
    reason="set PROMPTWISE_LIVE=1 and OPENAI_API_KEY",
)


@pytest.fixture(autouse=True)
def live_credentials(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    """Put the real values back after the suite-wide credential stripper removes them."""
    for key, value in _SNAPSHOT.items():
        monkeypatch.setenv(key, value)
    reset_firebase_app()
    yield
    reset_firebase_app()


@requires_firebase
def test_real_firebase_credentials_initialise_and_reject_a_bogus_token() -> None:
    """Proves the service account is valid, without needing a user to sign in."""
    from app.core.firebase import (
        FirebaseConfigurationError,
        TokenValidationFailure,
        get_app,
        verify_id_token,
    )

    try:
        get_app()  # raises if the credential file is unreadable or the project is wrong
    except FirebaseConfigurationError as error:
        pytest.fail(f"Firebase credentials are not usable: {error}", pytrace=False)

    # A structurally invalid token must be rejected, not accepted.
    with pytest.raises(TokenValidationFailure):
        verify_id_token("not-a-real-firebase-id-token")


@requires_openai
def test_real_openai_call_returns_a_contract_shaped_result() -> None:
    """One paid call, through the whole stack except Firebase verification."""
    from app.core.security import get_current_user
    from tests.support import ENDPOINT

    settings = Settings.from_env()
    app = create_app(settings)
    app.dependency_overrides[get_current_user] = lambda: {"uid": "live-test"}

    with TestClient(app) as client:
        response = client.post(
            ENDPOINT,
            json={
                "prompt": (
                    "please can you like make me a react todo app and also it should "
                    "have dark mode and also please make it look nice thanks"
                ),
                "targetModel": "chatgpt",
                "mode": "concise",
            },
            headers={"Authorization": "Bearer live-override"},
        )

    assert response.status_code == 200, response.text
    body = response.json()

    print("\n--- real provider result ---")
    print(body["optimizedPrompt"])

    assert body["optimizedPrompt"].strip(), "the provider must return actual text"
    assert isinstance(body["originalTokenCount"], int)
    assert isinstance(body["optimizedTokenCount"], int)
    assert body["tokenCountMethod"] == "estimated"
    assert body["tokensSaved"] == body["originalTokenCount"] - body["optimizedTokenCount"]
