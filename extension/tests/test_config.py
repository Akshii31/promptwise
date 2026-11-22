"""Tests for environment-based configuration."""

from __future__ import annotations

from collections.abc import Iterator

import pytest

from app.core.config import (
    DEFAULT_EXTENSION_ORIGIN_REGEX,
    ConfigurationError,
    Settings,
    get_settings,
)

ENV_KEYS = (
    "PROMPTWISE_ENV",
    "APP_NAME",
    "BACKEND_HOST",
    "BACKEND_PORT",
    "CORS_ALLOWED_ORIGINS",
    "CORS_ALLOWED_ORIGIN_REGEX",
    "LOG_LEVEL",
    "DOCS_ENABLED",
    "FIREBASE_PROJECT_ID",
    "FIREBASE_CREDENTIALS_FILE",
)


@pytest.fixture(autouse=True)
def isolated_environment(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    for key in ENV_KEYS:
        monkeypatch.delenv(key, raising=False)
    get_settings.cache_clear()
    yield
    get_settings.cache_clear()


def test_defaults_start_without_configuration() -> None:
    settings = Settings.from_env()

    assert settings.app_name == "PromptWise API"
    assert settings.service_name == "PromptWise"
    assert settings.version == "1.0.0"
    assert settings.environment == "development"
    assert settings.host == "127.0.0.1"
    assert settings.port == 8000
    assert settings.allowed_origins == ()
    assert settings.allowed_origin_regex == DEFAULT_EXTENSION_ORIGIN_REGEX
    assert settings.log_level == "INFO"
    assert settings.docs_enabled is True
    assert settings.firebase_project_id is None
    assert settings.firebase_credentials_file is None


def test_environment_overrides_are_parsed(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("PROMPTWISE_ENV", "production")
    monkeypatch.setenv("APP_NAME", "PromptWise API (prod)")
    monkeypatch.setenv("BACKEND_HOST", "0.0.0.0")
    monkeypatch.setenv("BACKEND_PORT", "9001")
    monkeypatch.setenv(
        "CORS_ALLOWED_ORIGINS",
        "http://localhost:5173, chrome-extension://abcdefghijklmnopabcdefghijklmnop",
    )
    monkeypatch.setenv("LOG_LEVEL", "warning")
    monkeypatch.setenv("FIREBASE_PROJECT_ID", "pw-prod")
    monkeypatch.setenv("FIREBASE_CREDENTIALS_FILE", "secrets/firebase-service-account.json")

    settings = Settings.from_env()

    assert settings.environment == "production"
    assert settings.app_name == "PromptWise API (prod)"
    assert settings.host == "0.0.0.0"
    assert settings.port == 9001
    assert settings.allowed_origins == (
        "http://localhost:5173",
        "chrome-extension://abcdefghijklmnopabcdefghijklmnop",
    )
    assert settings.allowed_origin_regex is None
    assert settings.log_level == "WARNING"
    assert settings.docs_enabled is False
    assert settings.firebase_project_id == "pw-prod"
    assert settings.firebase_credentials_file == "secrets/firebase-service-account.json"


def test_firebase_fields_are_optional_and_stay_none_without_environment() -> None:
    settings = Settings.from_env()

    assert settings.firebase_project_id is None
    assert settings.firebase_credentials_file is None


def test_production_can_disable_cors_origins_and_docs_independently(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("PROMPTWISE_ENV", "production")
    monkeypatch.setenv("DOCS_ENABLED", "true")

    settings = Settings.from_env()

    assert settings.allowed_origins == ()
    assert settings.allowed_origin_regex is None
    assert settings.docs_enabled is True


def test_invalid_environment_is_rejected(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("PROMPTWISE_ENV", "locall")

    with pytest.raises(ConfigurationError, match="Invalid PROMPTWISE_ENV"):
        Settings.from_env()


def test_wildcard_origin_is_rejected(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("CORS_ALLOWED_ORIGINS", "https://example.com,*")

    with pytest.raises(ConfigurationError, match="wildcard origins are not allowed"):
        Settings.from_env()


def test_origin_with_path_is_rejected(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("CORS_ALLOWED_ORIGINS", "http://localhost:5173/app")

    with pytest.raises(ConfigurationError, match="paths, queries, and fragments"):
        Settings.from_env()


def test_invalid_port_is_rejected(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("BACKEND_PORT", "70000")

    with pytest.raises(ConfigurationError, match="BACKEND_PORT must be between"):
        Settings.from_env()


def test_invalid_log_level_is_rejected(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("LOG_LEVEL", "verbose")

    with pytest.raises(ConfigurationError, match="Invalid LOG_LEVEL"):
        Settings.from_env()


def test_settings_are_cached_until_cleared(monkeypatch: pytest.MonkeyPatch) -> None:
    first = get_settings()
    monkeypatch.setenv("BACKEND_PORT", "9100")
    assert get_settings() is first

    get_settings.cache_clear()
    assert get_settings().port == 9100
