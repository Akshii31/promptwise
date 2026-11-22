"""Shared pytest fixtures for the backend test suite."""

from __future__ import annotations

import importlib
import os
from pathlib import Path

import pytest

from app.core import config

BACKEND_DIR = Path(__file__).resolve().parent.parent.parent


@pytest.fixture()
def settings(monkeypatch: pytest.MonkeyPatch) -> config.Settings:
    """Fresh settings with only the fields required by the tests."""
    monkeypatch.setattr(config, "BACKEND_DIR", BACKEND_DIR)
    monkeypatch.delenv("FIREBASE_PROJECT_ID", raising=False)
    monkeypatch.delenv("FIREBASE_CREDENTIALS_FILE", raising=False)
    monkeypatch.delenv("GOOGLE_APPLICATION_CREDENTIALS", raising=False)
    return config.Settings.from_env()
