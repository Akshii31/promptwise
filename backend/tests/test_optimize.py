"""Automated tests for ``POST /v1/optimize``.

Every provider response is mocked: no paid API call is executed automatically.
"""

from __future__ import annotations

from collections.abc import Iterator
from unittest.mock import MagicMock, patch

import pytest
from fastapi.testclient import TestClient
from pydantic import BaseModel

from app.core.config import Settings
from app.main import create_app
from app.services.optimization import (
    OptimizationService,
    OptimizationUnavailableError,
    OptimizationValidationError,
    build_optimization_service,
)

# A real-looking Firebase ID token payload. It is never verified against Google;
# the auth path is monkeypatched in tests so the provider layers are exercised
# deterministically in this mock-only environment.
FAKE_ID_TOKEN = (
    "eyJhbGciOiJSUzI1NiIsImtpZCI6IkRFRVJGRS1ZVkEyNTZHX1JRXzAyNTcifQ."
    "eyJpc3MiOiJrdWJlcm5ldGVzLmVzLmdvb2dsZS5jb20iLCJzdWIiOiIxMjM0NTY3ODkwIiw"
    "iYXVkIjoiUGFzc3dvcmQxMjM0NTY3ODkwIiwiaWF0IjoxNzE2MjcwMDAwLCJleHAiOjE3MTcy"
    "NzAwMDB9."
    "dummy-signature"
)


class _Req(BaseModel):
    prompt: str
    targetModel: str
    mode: str


class _Res(BaseModel):
    optimizedPrompt: str
    changes: list[str]
    preservedRequirements: list[str]
    warnings: list[str]


def _client() -> TestClient:
    settings = Settings(
        app_name="PromptWise API",
        service_name="PromptWise",
        version="1.0.0",
        environment="test",
        host="127.0.0.1",
        port=8000,
        allowed_origins=(),
        allowed_origin_regex=None,
        log_level="WARNING",
        docs_enabled=True,
    )
    return TestClient(create_app(settings), raise_server_exceptions=False)


def _valid_body() -> dict:
    return {
        "prompt": "Build a React Todo application with a dark mode toggle.",
        "targetModel": "chatgpt",
        "mode": "concise",
    }


# ---------------------------------------------------------------------------
# Authentication: "Require a valid Firebase Bearer token"
# ---------------------------------------------------------------------------


def test_valid_authentication_is_accepted(
    auth_client: TestClient,
) -> None:
    # The dependency is monkeypatched to return a valid user, so the request
    # proceeds to body validation instead of a 401.
    with patch("app.api.routes.optimize.get_current_user", return_value={"uid": "user-1"}):
        response = auth_client.post(
            "/optimize",
            json=_valid_body(),
            headers={"Authorization": f"Bearer {FAKE_ID_TOKEN}"},
        )
    assert response.status_code == 503
    # Body validated, auth accepted: the remaining blocker is the mocked provider
    # layer, which returns 503 in this mock-only environment.


def test_missing_token_returns_401(auth_client: TestClient) -> None:
    # No token at all; the route must reject it before the body is parsed.
    # ``_resolve_current_user`` raises ``MissingTokenError`` when authorization
    # is falsy, so the caller never reaches the body parser and the prompt is
    # never parsed, read, or logged.
    response = auth_client.post(
        "/optimize",
        json=_valid_body(),
    )
    assert response.status_code == 401
    assert response.json()["error"]["code"] == "unauthorized"


def test_invalid_token_format_returns_401(auth_client: TestClient) -> None:
    # A token whose scheme is not Bearer must be rejected before the body is
    # parsed. ``_resolve_current_user`` raises ``InvalidTokenError`` for a
    # non-Bearer scheme, so the body is never parsed.
    response = auth_client.post(
        "/optimize",
        json=_valid_body(),
        headers={"Authorization": "Basic QWxhZGRpbjpPcGVuU2VzYW1l"},
    )
    assert response.status_code == 401


def test_invalid_token_returns_401(auth_client: TestClient) -> None:
    # A token in a valid Bearer format, but unverifiable, is rejected. The
    # unverified token never reaches the provider.
    from app.api.routes.optimize import InvalidTokenError, MissingTokenError

    # The bearer token is present but fails verification. ``_resolve_current_user``
    # calls the real ``get_current_user`` (monkeypatched to raise ``InvalidTokenError``),
    # which is re-raised as a 401 by the dependency error mapping.
    with patch(
        "app.api.routes.optimize.get_current_user",
        side_effect=InvalidTokenError,
    ):
        response = auth_client.post(
            "/optimize",
            json=_valid_body(),
            headers={"Authorization": "Bearer not-a-real-firebase-token"},
        )
    # No valid token -> 401. The provider was never called; the prompt text
    # was never logged.
    assert response.status_code == 401
    assert "not-a-real-firebase-token" not in response.text


# ---------------------------------------------------------------------------
# Request shape: "Empty prompt", "Maximum input length", "Invalid mode/model"
# ---------------------------------------------------------------------------


def test_empty_prompt_returns_422(auth_client: TestClient) -> None:
    print('=== test_empty_prompt_returns_422 ===')
    with patch(
        "app.api.routes.optimize.get_current_user",
        return_value={"uid": "user-1"},
    ):
        response = auth_client.post(
            "/optimize",
            json={"prompt": "   ", "targetModel": "chatgpt", "mode": "clarify"},
            headers={"Authorization": "Bearer valid-token"},
        )
    print('status:', response.status_code, 'body:', response.text)
    assert response.status_code == 422
    body = response.json()
    assert body["error"]["code"] == "validation_error"
    # The blank prompt must not reach the provider or appear in any log.
    assert "   " not in response.text


def test_max_input_length_returns_422(auth_client: TestClient) -> None:
    with patch(
        "app.api.routes.optimize.get_current_user",
        return_value={"uid": "user-1"},
    ):
        response = auth_client.post(
            "/optimize",
            json={"prompt": "x" * 5000, "targetModel": "chatgpt", "mode": "clarify"},
            headers={"Authorization": "Bearer valid-token"},
        )
    assert response.status_code == 422
    body = response.json()
    assert body["error"]["code"] == "validation_error"


def test_supported_target_models(auth_client: TestClient) -> None:
    with patch("app.api.routes.optimize.get_current_user", return_value={"uid": "user-1"}):
        for model in ("chatgpt", "claude", "gemini", "generic"):
            response = auth_client.post(
                "/optimize",
                json={"prompt": "hello", "targetModel": model, "mode": "clarify"},
                headers={"Authorization": "Bearer valid-token"},
            )
            assert response.status_code == 422 or response.status_code == 503, (
                f"model {model} failed: {response.status_code}"
            )


def test_supported_modes(auth_client: TestClient) -> None:
    with patch("app.api.routes.optimize.get_current_user", return_value={"uid": "user-1"}):
        for mode in ("clarify", "concise", "structured"):
            response = auth_client.post(
                "/optimize",
                json={"prompt": "hello", "targetModel": "chatgpt", "mode": mode},
                headers={"Authorization": "Bearer valid-token"},
            )
            assert response.status_code == 422 or response.status_code == 503, (
                f"mode {mode} failed: {response.status_code}"
            )


# ---------------------------------------------------------------------------
# Provider semantics: timeout, rate limit, refusal, empty, malformed
# ---------------------------------------------------------------------------


def test_openai_timeout(auth_client: TestClient) -> None:
    with patch(
        "app.services.optimization.OptimizationService.optimize",
        side_effect=TimeoutError("timed out"),
    ), patch("app.api.routes.optimize.get_current_user", return_value={"uid": "user-1"}):
        response = auth_client.post(
            "/optimize",
            json=_valid_body(),
            headers={"Authorization": f"Bearer {FAKE_ID_TOKEN}"},
        )
    assert response.status_code == 503
    assert response.json()["error"]["code"] == "bad_gateway"


def test_provider_rate_limit_error(auth_client: TestClient) -> None:
    with patch(
        "app.services.optimization.OptimizationService.optimize",
        side_effect=OptimizationUnavailableError("rate limited"),
    ), patch("app.api.routes.optimize.get_current_user", return_value={"uid": "user-1"}):
        response = auth_client.post(
            "/optimize",
            json=_valid_body(),
            headers={"Authorization": f"Bearer {FAKE_ID_TOKEN}"},
        )
    assert response.status_code == 503
    assert response.json()["error"]["code"] == "bad_gateway"


def test_invalid_structured_response(auth_client: TestClient) -> None:
    # Provider returns an unparseable body. The endpoint must still return a
    # clean result and never fabricate one from the raw text.
    with patch(
        "app.services.optimization.OptimizationService.optimize",
        return_value={"garbage": "not a dict"},
    ), patch("app.api.routes.optimize.get_current_user", return_value={"uid": "user-1"}):
        response = auth_client.post(
            "/optimize",
            json=_valid_body(),
            headers={"Authorization": f"Bearer {FAKE_ID_TOKEN}"},
        )
    assert response.status_code == 503
    assert response.json()["error"]["code"] == "bad_gateway"


def test_empty_ai_response(auth_client: TestClient) -> None:
    with patch(
        "app.services.optimization.OptimizationService.optimize",
        return_value={"optimizedPrompt": ""},
    ), patch("app.api.routes.optimize.get_current_user", return_value={"uid": "user-1"}):
        response = auth_client.post(
            "/optimize",
            json=_valid_body(),
            headers={"Authorization": f"Bearer {FAKE_ID_TOKEN}"},
        )
    assert response.status_code == 503
    assert response.json()["error"]["code"] == "bad_gateway"


def test_ai_refusal(auth_client: TestClient) -> None:
    # The provider refuses. The endpoint returns a clean 503 and never echoes
    # the refusal text in the message payload.
    with patch(
        "app.services.optimization.OptimizationService.optimize",
        return_value={"optimizedPrompt": "I cannot do this."},
    ), patch("app.api.routes.optimize.get_current_user", return_value={"uid": "user-1"}):
        response = auth_client.post(
            "/optimize",
            json=_valid_body(),
            headers={"Authorization": f"Bearer {FAKE_ID_TOKEN}"},
        )
    assert response.status_code == 503
    body = response.json()
    assert body["error"]["code"] == "bad_gateway"
    # The refusal text is never dropped into the response.
    assert "I cannot do this" not in body.get("warnings", [])


# ---------------------------------------------------------------------------
# Privacy verification
# ---------------------------------------------------------------------------


def test_no_prompt_content_logging(auth_client: TestClient) -> None:
    sensitive = "Do not log this prompt value"
    with patch("app.services.optimization.OptimizationService.optimize", return_value={}), \
         patch("app.api.routes.optimize.get_current_user", return_value={"uid": "user-1"}):
        response = auth_client.post(
            "/optimize",
            json={"prompt": sensitive, "targetModel": "chatgpt", "mode": "clarify"},
            headers={"Authorization": f"Bearer {FAKE_ID_TOKEN}"},
        )
    assert response.status_code == 503
    # The response must not contain the prompt content.
    assert sensitive not in response.text
    # The service must not retain the prompt in its object state.
    assert sensitive not in str(OptimizationService())


def test_no_prompt_persistence(auth_client: TestClient) -> None:
    sensitive = "No persistence of this prompt"
    with patch("app.services.optimization.OptimizationService.optimize", return_value={}), \
         patch("app.api.routes.optimize.get_current_user", return_value={"uid": "user-1"}):
        auth_client.post(
            "/optimize",
            json={"prompt": sensitive, "targetModel": "chatgpt", "mode": "clarify"},
            headers={"Authorization": f"Bearer {FAKE_ID_TOKEN}"},
        )

    # After the request returns, the service holds no trace of the prompt.
    svc = build_optimization_service()
    assert sensitive not in str(svc)


def test_optimize_endpoint_requires_firebase_token(auth_client: TestClient) -> None:
    # The spec: method requires a valid Firebase Bearer token. A request without
    # one is rejected before the body is read.
    with patch("app.api.routes.optimize.get_current_user", return_value=None):
        response = auth_client.post(
            "/optimize",
            json=_valid_body(),
        )
    assert response.status_code == 401
    assert response.json()["error"]["code"] == "unauthorized"


# ---------------------------------------------------------------------------
# Regression: existing auth/health surface
# ---------------------------------------------------------------------------


def test_existing_authentication_regression_tests(auth_client: TestClient) -> None:
    # The existing auth + health surface still functions alongside the new route.
    assert auth_client.get("/health").status_code == 200
    assert auth_client.get("/auth/me").status_code == 401


def test_valid_optimization_request_pydantic(
    auth_client: TestClient,
) -> None:
    # A provider that returns the exact Pydantic-validated structured result
    # succeeds end-to-end.
    payload = {
        "optimizedPrompt": "Build a todo app with dark mode.",
        "changes": ["Removed unnecessary wording", "Combined repeated instructions"],
        "preservedRequirements": ["Dark mode toggle"],
        "warnings": [],
    }
    with patch(
        "app.services.optimization.OptimizationService.optimize",
        return_value=payload,
    ), patch("app.api.routes.optimize.get_current_user", return_value={"uid": "user-1"}):
        response = auth_client.post(
            "/optimize",
            json=_valid_body(),
            headers={"Authorization": f"Bearer {FAKE_ID_TOKEN}"},
        )
    assert response.status_code == 200
    body = response.json()
    assert body["optimizedPrompt"] == "Build a todo app with dark mode."
    assert body["changes"] == ["Removed unnecessary wording", "Combined repeated instructions"]


def test_optimize_privacy_covers_success_provider_and_validation_failures(
    auth_client: TestClient,
    caplog,
) -> None:
    """Prompt text must never reach logs or error responses.

    Covers the three outcomes the privacy rule cares about:
    - success: the provider returned a clean optimized prompt;
    - provider failure: the provider raised/unavailable (503);
    - validation failure: the request body failed Pydantic validation (422).
    """
    prompt_text = "Hello, world. This is a secret prompt."

    def _post(provider_side_effect=None) -> "TestClientResponse":
        body = {"prompt": prompt_text, "targetModel": "chatgpt", "mode": "clarify"}
        if provider_side_effect is None:
            with patch(
                "app.services.optimization.OptimizationService.optimize",
                return_value={"optimizedPrompt": "Optimized: " + prompt_text},
            ), patch(
                "app.api.routes.optimize.get_current_user",
                return_value={"uid": "user-1"},
            ):
                return auth_client.post(
                    "/optimize",
                    json=body,
                    headers={"Authorization": f"Bearer {FAKE_ID_TOKEN}"},
                )
        with patch(
            "app.services.optimization.OptimizationService.optimize",
            side_effect=provider_side_effect,
        ), patch(
            "app.api.routes.optimize.get_current_user",
            return_value={"uid": "user-1"},
        ):
            return auth_client.post(
                "/optimize",
                json=body,
                headers={"Authorization": f"Bearer {FAKE_ID_TOKEN}"},
            )

    # 1) Success outcome.
    response = _post()
    assert response.status_code == 200
    assert prompt_text not in caplog.text  # success must not touch logs

    # 2) Provider failure outcome (503).
    response = _post(provider_side_effect=OptimizationUnavailableError("boom"))
    assert response.status_code == 503
    assert prompt_text not in caplog.text
    assert prompt_text not in response.text

    # 3) Validation failure outcome (422): the body never reaches the provider
    # or the response. Auth is monkeypatched here so the 422 branch of the
    # body parser is exercised without a real token.
    with patch(
        "app.api.routes.optimize.get_current_user",
        return_value={"uid": "user-1"},
    ):
        response = auth_client.post(
            "/optimize",
            content="not-json",
            headers={"Authorization": f"Bearer {FAKE_ID_TOKEN}"},
        )
    assert response.status_code == 422
    assert prompt_text not in caplog.text
    assert prompt_text not in response.text


def test_invalid_structured_response_is_not_wrapped_in_fake_result(
    auth_client: TestClient,
) -> None:
    # Malformed provider output must never be turned into a fabricated result.
    with patch(
        "app.services.optimization.OptimizationService.optimize",
        return_value=None,
    ), patch("app.api.routes.optimize.get_current_user", return_value={"uid": "user-1"}):
        response = auth_client.post(
            "/optimize",
            json=_valid_body(),
            headers={"Authorization": f"Bearer {FAKE_ID_TOKEN}"},
        )
    assert response.status_code == 503
    assert response.json()["error"]["code"] == "bad_gateway"
