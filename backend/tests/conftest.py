"""Shared pytest fixtures.

Tests build the app from explicit settings so a developer's local .env cannot
change their outcome.
"""

from __future__ import annotations

import os
from collections.abc import Iterator
from unittest.mock import MagicMock, patch

import pytest
from fastapi.testclient import TestClient

from app.core.config import Settings
from app.core.config import DEFAULT_EXTENSION_ORIGIN_REGEX
from app.core.firebase import get_auth, reset_firebase_app, set_firebase_project_id
from app.main import create_app

# A real-looking Firebase ID token payload. It is never verified against Google;
# the tests monkeypatch get_current_user / verify_id_token so the auth path is
# deterministic in this mock-only environment.
FAKE_ID_TOKEN = "eyJhbGciOiJSUzI1NiIsImtpZCI6IkRFRVJGRS1ZVkEyNTZHX1JRXzAyNTcifQ." \
    "eyJpc3MiOiJrdWJlcm5ldGVzLmVzLmdvb2dsZS5jb20iLCJzdWIiOiIxMjM0NTY3ODkwIiw" \
    "iYXVkIjoiUGFzc3dvcmQxMjM0NTY3ODkwIiwiaWF0IjoxNzE2MjcwMDAwLCJleHAiOjE3MTcy" \
    "NzAwMDB9." \
    "dummy-signature"


@pytest.fixture(autouse=True)
def _isolated_firebase(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    """Ensure Firebase always starts from a clean unconfigured state in tests."""
    # No Firebase credentials in the test environment:
    for key in ("FIREBASE_PROJECT_ID", "FIREBASE_CREDENTIALS_FILE", "GOOGLE_APPLICATION_CREDENTIALS"):
        monkeypatch.delenv(key, raising=False)
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)
    reset_firebase_app()
    yield
    reset_firebase_app()


@pytest.fixture
def settings() -> Settings:
    return Settings(
        app_name="PromptWise API",
        service_name="PromptWise",
        version="1.0.0",
        environment="test",
        host="127.0.0.1",
        port=8000,
        allowed_origins=(
            "chrome-extension://abcdefghijklmnopabcdefghijklmnop",
        ),
        allowed_origin_regex=DEFAULT_EXTENSION_ORIGIN_REGEX,
        log_level="WARNING",
        docs_enabled=True,
    )


@pytest.fixture
def client(settings: Settings) -> Iterator[TestClient]:
    # The context manager runs startup/shutdown, proving the app boots.
    with TestClient(create_app(settings)) as test_client:
        yield test_client


@pytest.fixture
def auth_client(client: TestClient) -> TestClient:
    """A client whose /optimize route sees a valid (monkeypatched) token.

    Tests that hit the OpenAI provider layer use this so the auth dependency is
    satisfied without a real Firebase credential. The token value itself is
    irrelevant: verify_id_token is monkeypatched below.
    """
    return client
