"""Constants shared by the test suite.

Kept out of ``conftest.py`` so test modules can import them without depending on
how pytest resolves the conftest module name.
"""

from __future__ import annotations

from typing import Any

# A structurally valid but unsigned JWT. It is never verified against Google:
# the auth dependency's verifier is patched in tests.
FAKE_ID_TOKEN = (
    "eyJhbGciOiJSUzI1NiIsImtpZCI6IkRFRVJGRS1ZVkEyNTZHX1JRXzAyNTcifQ."
    "eyJpc3MiOiJodHRwczovL3NlY3VyZXRva2VuLmdvb2dsZS5jb20vcHJvbXB0d2lzZSIsInN1YiI6InVzZXItMSIsImF1ZCI6InByb21wdHdpc2UiLCJpYXQiOjE3MTYyNzAwMDAsImV4cCI6MTcxNjI3MzYwMH0."
    "dummy-signature"
)

# What the provider is mocked to return: the exact JSON object the service expects.
VALID_RESULT: dict[str, Any] = {
    "optimizedPrompt": "Build a todo app with a dark mode toggle.",
    "changes": ["Removed repeated instructions.", "Shortened the introduction."],
    "preservedRequirements": ["Dark mode toggle"],
    "warnings": [],
}

ENDPOINT = "/v1/optimize"
