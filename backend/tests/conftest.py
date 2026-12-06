"""Shared pytest fixtures.

Tests build the app from explicit settings so a developer's local .env cannot
change their outcome. Firebase and the AI provider are always mocked here: the
suite must pass with no network, no credentials, and no paid API call.
"""

from __future__ import annotations

import json
import os
from collections.abc import Iterator
from typing import Any
from unittest.mock import patch

import pytest
from fastapi.testclient import TestClient

from app.core.config import DEFAULT_EXTENSION_ORIGIN_REGEX, Settings
from app.core.firebase import reset_firebase_app
from app.main import create_app

CREDENTIAL_ENV_KEYS = (
    "FIREBASE_PROJECT_ID",
    "FIREBASE_CREDENTIALS_FILE",
    "GOOGLE_APPLICATION_CREDENTIALS",
    "OPENAI_API_KEY",
    "OPENAI_MODEL",
)


@pytest.fixture(autouse=True)
def isolated_environment(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    """Start every test from a clean, credential-free environment."""
    for key in CREDENTIAL_ENV_KEYS:
        monkeypatch.delenv(key, raising=False)
    monkeypatch.setenv("FIREBASE_PROJECT_ID", "promptwise-test")
    reset_firebase_app()
    yield
    reset_firebase_app()


@pytest.fixture
def settings(tmp_path) -> Settings:
    return Settings(
        app_name="PromptWise API",
        service_name="PromptWise",
        version="1.0.0",
        environment="test",
        host="127.0.0.1",
        port=8000,
        allowed_origins=("chrome-extension://abcdefghijklmnopabcdefghijklmnop",),
        allowed_origin_regex=DEFAULT_EXTENSION_ORIGIN_REGEX,
        log_level="WARNING",
        docs_enabled=True,
        max_input_chars=4000,
        max_output_chars=40000,
        # Never write the quota database into the repository: each test gets its own
        # temporary file, and an in-memory quota keeps unrelated tests independent.
        quota_backend="memory",
        quota_db_path=str(tmp_path / "quota.db"),
    )


@pytest.fixture
def client(settings: Settings) -> Iterator[TestClient]:
    # The context manager runs startup/shutdown, proving the app boots.
    with TestClient(create_app(settings)) as test_client:
        yield test_client


@pytest.fixture
def verified_user() -> dict[str, Any]:
    """Claims the Admin SDK would return for a valid token."""
    return {"uid": "user-1", "email": "user@example.com", "aud": "promptwise-test"}


@pytest.fixture
def auth_client(client: TestClient, verified_user: dict[str, Any]) -> Iterator[TestClient]:
    """A client whose auth dependency verifies a token successfully."""
    with patch("app.core.security.verify_id_token", return_value=dict(verified_user)):
        yield client


class _FakeProviderResponse:
    """Mimics the Responses API object: the service reads ``output_text`` only."""

    def __init__(self, text: str) -> None:
        self.output_text = text


@pytest.fixture
def provider_text() -> Any:
    """Patch the single seam between the service and the OpenAI SDK."""

    def _install(payload: dict[str, Any] | str) -> Any:
        text = payload if isinstance(payload, str) else json.dumps(payload)
        return patch(
            "app.services.optimization._OpenAIService._create_response",
            return_value=_FakeProviderResponse(text),
        )

    return _install


@pytest.fixture(autouse=True)
def no_debug_log_left_behind() -> Iterator[None]:
    """The service must never create a prompt log. Fail loudly if one appears."""
    names = ("route_debug.log", "debug.log")
    for name in names:
        if os.path.exists(name):
            os.remove(name)
    yield
    for name in names:
        assert not os.path.exists(name), f"{name} was created during the test"
