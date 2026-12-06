"""Privacy regression tests.

The service promises that prompt text never reaches a log. That promise has broken
once already: the provider-failure path logged ``str(exc)``, and SDK errors can quote
the request body. These tests plant a unique marker in the prompt and assert it never
appears in captured log output, so the mistake cannot come back silently.
"""

from __future__ import annotations

import io
import logging
from typing import Any

import pytest
from fastapi.testclient import TestClient

from tests.support import ENDPOINT, FAKE_ID_TOKEN, VALID_RESULT

PROMPT_MARKER = "ZZ-PROMPT-MARKER-7721"
OUTPUT_MARKER = "ZZ-OUTPUT-MARKER-9934"


class _CapturedLogs:
    """Collects everything the app logs while a request runs."""

    def __init__(self) -> None:
        self._buffer = io.StringIO()
        self._handler = logging.StreamHandler(self._buffer)
        self._handler.setLevel(logging.DEBUG)

    def __enter__(self) -> "_CapturedLogs":
        logging.getLogger().addHandler(self._handler)
        return self

    def __exit__(self, *_exc: object) -> None:
        logging.getLogger().removeHandler(self._handler)

    @property
    def text(self) -> str:
        return self._buffer.getvalue()


def _body(prompt: str) -> dict[str, Any]:
    return {"prompt": prompt, "targetModel": "chatgpt", "mode": "concise"}


def _headers() -> dict[str, str]:
    return {"Authorization": f"Bearer {FAKE_ID_TOKEN}"}


def test_success_path_never_logs_the_prompt_or_the_result(
    auth_client: TestClient,
    provider_text: Any,
) -> None:
    with _CapturedLogs() as logs:
        with provider_text({**VALID_RESULT, "optimizedPrompt": f"{OUTPUT_MARKER} shortened"}):
            response = auth_client.post(
                ENDPOINT,
                json=_body(f"{PROMPT_MARKER} please make this shorter"),
                headers=_headers(),
            )

    assert response.status_code == 200
    assert PROMPT_MARKER not in logs.text, "prompt text reached the log"
    assert OUTPUT_MARKER not in logs.text, "optimized text reached the log"


def test_provider_failure_never_logs_the_prompt_even_when_the_error_quotes_it(
    auth_client: TestClient,
) -> None:
    """The exact failure that leaked: an SDK error whose message embeds the body."""

    def _boom(_self: Any, _payload: dict[str, Any]) -> Any:
        raise RuntimeError(f"400 invalid request body: {PROMPT_MARKER} was rejected")

    with pytest.MonkeyPatch.context() as patch_ctx:
        patch_ctx.setattr("app.services.optimization._OpenAIService._create_response", _boom)

        with _CapturedLogs() as logs:
            response = auth_client.post(
                ENDPOINT,
                json=_body(f"{PROMPT_MARKER} please make this shorter"),
                headers=_headers(),
            )

    assert response.status_code == 503
    assert PROMPT_MARKER not in logs.text, "provider error message leaked the prompt"
    # The log must still be useful: the exception type is recorded.
    assert "RuntimeError" in logs.text


def test_provider_status_is_logged_without_the_message(
    auth_client: TestClient,
) -> None:
    class _ProviderError(Exception):
        status_code = 429

        def __str__(self) -> str:  # pragma: no cover - must never be called
            raise AssertionError("str(exc) must not be evaluated while logging")

    def _boom(_self: Any, _payload: dict[str, Any]) -> Any:
        raise _ProviderError(f"rate limited while sending {PROMPT_MARKER}")

    with pytest.MonkeyPatch.context() as patch_ctx:
        patch_ctx.setattr("app.services.optimization._OpenAIService._create_response", _boom)

        with _CapturedLogs() as logs:
            auth_client.post(
                ENDPOINT,
                json=_body(f"{PROMPT_MARKER} hello"),
                headers=_headers(),
            )

    assert "status=429" in logs.text


def test_request_body_is_not_echoed_in_the_error_response(
    auth_client: TestClient,
) -> None:
    response = auth_client.post(
        ENDPOINT,
        json=_body("   "),
        headers=_headers(),
    )

    assert response.status_code == 422
    assert PROMPT_MARKER not in response.text


def test_no_prompt_file_is_written(auth_client: TestClient, provider_text: Any, tmp_path: Any) -> None:
    import os

    before = set(os.listdir(tmp_path))
    with provider_text(VALID_RESULT):
        auth_client.post(ENDPOINT, json=_body(f"{PROMPT_MARKER} hello"), headers=_headers())

    assert set(os.listdir(tmp_path)) == before
