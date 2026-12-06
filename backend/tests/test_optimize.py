"""Automated tests for ``POST /v1/optimize``.

Every provider response is mocked through one seam (``_create_response``): no paid
API call is executed automatically, and no real Firebase token is verified. Status
codes are asserted exactly; a test that accepts "422 or 503" hides a broken pipeline.
"""

from __future__ import annotations

import logging
from dataclasses import replace
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app.main import create_app
from app.schemas.optimize import OptimizationRequest
from app.services.optimization import (
    OptimizationUnavailableError,
    build_optimization_service,
)
from tests.fakes import _FakeProviderResponse
from tests.support import ENDPOINT, FAKE_ID_TOKEN, VALID_RESULT


def _body(prompt: str = "Build a React todo app with a dark mode toggle.") -> dict[str, Any]:
    return {"prompt": prompt, "targetModel": "chatgpt", "mode": "concise"}


def _auth(token: str = FAKE_ID_TOKEN) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


# ---------------------------------------------------------------------------
# Authentication
# ---------------------------------------------------------------------------


def test_valid_token_reaches_provider_and_returns_200(
    auth_client: TestClient,
    provider_text: Any,
) -> None:
    with provider_text(VALID_RESULT):
        response = auth_client.post(ENDPOINT, json=_body(), headers=_auth())

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["optimizedPrompt"] == VALID_RESULT["optimizedPrompt"]
    assert body["changeSummary"] == VALID_RESULT["changes"]
    assert body["preservedRequirements"] == VALID_RESULT["preservedRequirements"]
    assert body["validationStatus"] == "passed"
    assert body["validationIssues"] == []


def test_token_metrics_are_present_and_labelled_as_estimates(
    auth_client: TestClient,
    provider_text: Any,
) -> None:
    with provider_text(VALID_RESULT):
        body = auth_client.post(ENDPOINT, json=_body(), headers=_auth()).json()

    assert isinstance(body["originalTokenCount"], int)
    assert isinstance(body["optimizedTokenCount"], int)
    assert isinstance(body["tokensSaved"], int)
    assert body["tokenCountMethod"] == "estimated"


def test_token_metrics_match_the_returned_prompts(
    auth_client: TestClient,
    provider_text: Any,
) -> None:
    """The counts must describe the text that actually shipped."""
    from app.services.tokens import count_tokens

    prompt = "Build a React todo app with a dark mode toggle."
    with provider_text(VALID_RESULT):
        body = auth_client.post(ENDPOINT, json=_body(prompt), headers=_auth()).json()

    assert body["originalTokenCount"] == count_tokens(prompt, "chatgpt").tokens  # type: ignore[union-attr]
    assert body["optimizedTokenCount"] == count_tokens(  # type: ignore[union-attr]
        body["optimizedPrompt"], "chatgpt"
    ).tokens
    assert body["tokensSaved"] == (
        body["originalTokenCount"] - body["optimizedTokenCount"]
    )


def test_growth_is_reported_honestly(
    auth_client: TestClient,
    provider_text: Any,
) -> None:
    """A rewrite longer than the original must show negative savings."""
    prompt = "short"
    longer = "a much longer rewritten prompt " * 20 + prompt
    with provider_text({**VALID_RESULT, "optimizedPrompt": longer}):
        body = auth_client.post(ENDPOINT, json=_body(prompt), headers=_auth()).json()

    assert body["fallbackUsed"] is False
    assert body["tokensSaved"] < 0
    assert body["reductionPercent"] < 0


def test_missing_authorization_returns_401(client: TestClient) -> None:
    response = client.post(ENDPOINT, json=_body())

    assert response.status_code == 401
    assert response.json()["error"]["code"] == "unauthorized"


def test_non_bearer_scheme_returns_401(client: TestClient) -> None:
    response = client.post(
        ENDPOINT,
        json=_body(),
        headers={"Authorization": "Basic QWxhZGRpbjpPcGVuU2VzYW1l"},
    )

    assert response.status_code == 401
    assert response.json()["error"]["code"] == "unauthorized"


def test_unverifiable_token_returns_401_without_leaking_it(client: TestClient) -> None:
    from app.core.firebase import TokenValidationFailure

    def _reject(_token: str) -> dict:
        raise TokenValidationFailure("bad")

    with pytest.MonkeyPatch.context() as patch_ctx:
        patch_ctx.setattr("app.core.security.verify_id_token", _reject)
        response = client.post(
            ENDPOINT,
            json=_body(),
            headers=_auth("not-a-real-firebase-token"),
        )

    assert response.status_code == 401
    assert "not-a-real-firebase-token" not in response.text


def test_firebase_unavailable_returns_503(client: TestClient) -> None:
    from app.core.firebase import AuthUnavailableError

    def _down(_token: str) -> dict:
        raise AuthUnavailableError("down")

    with pytest.MonkeyPatch.context() as patch_ctx:
        patch_ctx.setattr("app.core.security.verify_id_token", _down)
        response = client.post(ENDPOINT, json=_body(), headers=_auth())

    assert response.status_code == 503
    assert response.json()["error"]["code"] == "service_unavailable"


def test_auth_me_returns_verified_uid(auth_client: TestClient) -> None:
    response = auth_client.get("/v1/auth/me", headers=_auth())

    assert response.status_code == 200
    assert response.json() == {"authenticated": True, "uid": "user-1"}


def test_auth_me_requires_a_token(client: TestClient) -> None:
    assert client.get("/v1/auth/me").status_code == 401


def test_auth_me_never_returns_token_material(auth_client: TestClient) -> None:
    body = auth_client.get("/v1/auth/me", headers=_auth()).json()

    assert set(body) == {"authenticated", "uid"}
    assert FAKE_ID_TOKEN not in str(body)


# ---------------------------------------------------------------------------
# Request validation
# ---------------------------------------------------------------------------


def test_blank_prompt_returns_422(auth_client: TestClient) -> None:
    response = auth_client.post(ENDPOINT, json=_body("   "), headers=_auth())

    assert response.status_code == 422
    assert response.json()["error"]["code"] == "validation_error"


@pytest.mark.parametrize("prompt", ["", "   "])
def test_empty_prompt_never_echoes_the_submitted_text(
    auth_client: TestClient,
    prompt: str,
) -> None:
    response = auth_client.post(ENDPOINT, json=_body(prompt), headers=_auth())

    assert response.status_code == 422
    assert response.json()["error"]["message"] == "Request validation failed."


def test_prompt_over_the_limit_returns_422(auth_client: TestClient) -> None:
    response = auth_client.post(ENDPOINT, json=_body("x" * 4001), headers=_auth())

    assert response.status_code == 422
    assert "4000" in response.json()["error"]["message"]


def test_prompt_at_the_limit_is_accepted(
    auth_client: TestClient,
    provider_text: Any,
) -> None:
    with provider_text(VALID_RESULT):
        response = auth_client.post(ENDPOINT, json=_body("x" * 4000), headers=_auth())

    assert response.status_code == 200


@pytest.mark.parametrize("target", ["chatgpt", "claude", "gemini", "generic"])
def test_every_supported_target_model_is_accepted(
    auth_client: TestClient,
    provider_text: Any,
    target: str,
) -> None:
    with provider_text(VALID_RESULT):
        response = auth_client.post(
            ENDPOINT,
            json={**_body(), "targetModel": target},
            headers=_auth(),
        )

    assert response.status_code == 200, response.text


@pytest.mark.parametrize("target", ["claude", "gemini", "generic"])
def test_non_chatgpt_targets_report_unavailable_tokens(
    auth_client: TestClient,
    provider_text: Any,
    target: str,
) -> None:
    """No honest counter exists for these, so the numbers must be null, not guesses."""
    with provider_text(VALID_RESULT):
        body = auth_client.post(
            ENDPOINT,
            json={**_body(), "targetModel": target},
            headers=_auth(),
        ).json()

    for key in ("originalTokenCount", "optimizedTokenCount", "tokensSaved", "reductionPercent"):
        assert body[key] is None, key
    assert body["tokenCountMethod"] is None
    # The rewrite itself still happened and is still valid.
    assert body["optimizedPrompt"] == VALID_RESULT["optimizedPrompt"]
    assert body["fallbackUsed"] is False


def test_chatgpt_still_gets_an_estimate(
    auth_client: TestClient,
    provider_text: Any,
) -> None:
    with provider_text(VALID_RESULT):
        body = auth_client.post(
            ENDPOINT,
            json={**_body(), "targetModel": "chatgpt"},
            headers=_auth(),
        ).json()

    assert isinstance(body["originalTokenCount"], int)
    assert isinstance(body["tokensSaved"], int)
    assert body["tokenCountMethod"] == "estimated"


@pytest.mark.parametrize("mode", ["clarify", "concise", "structured"])
def test_every_supported_mode_is_accepted(
    auth_client: TestClient,
    provider_text: Any,
    mode: str,
) -> None:
    with provider_text(VALID_RESULT):
        response = auth_client.post(
            ENDPOINT,
            json={**_body(), "mode": mode},
            headers=_auth(),
        )

    assert response.status_code == 200, response.text


def test_unsupported_model_returns_422(auth_client: TestClient) -> None:
    response = auth_client.post(
        ENDPOINT,
        json={**_body(), "targetModel": "gpt-9"},
        headers=_auth(),
    )

    assert response.status_code == 422


def test_unsupported_mode_returns_422(auth_client: TestClient) -> None:
    response = auth_client.post(
        ENDPOINT,
        json={**_body(), "mode": "aggressive"},
        headers=_auth(),
    )

    assert response.status_code == 422


def test_unknown_field_is_rejected(auth_client: TestClient) -> None:
    response = auth_client.post(
        ENDPOINT,
        json={**_body(), "userId": "someone-else"},
        headers=_auth(),
    )

    assert response.status_code == 422


def test_malformed_json_returns_422(auth_client: TestClient) -> None:
    response = auth_client.post(
        ENDPOINT,
        content="not-json",
        headers={**_auth(), "Content-Type": "application/json"},
    )

    assert response.status_code == 422


# ---------------------------------------------------------------------------
# Provider failure modes
# ---------------------------------------------------------------------------


def test_provider_returns_non_json_returns_503(
    auth_client: TestClient,
    provider_text: Any,
) -> None:
    with provider_text("I cannot do this."):
        response = auth_client.post(ENDPOINT, json=_body(), headers=_auth())

    assert response.status_code == 503
    assert response.json()["error"]["code"] == "service_unavailable"


def test_provider_returns_empty_output_returns_503(
    auth_client: TestClient,
    provider_text: Any,
) -> None:
    with provider_text(""):
        response = auth_client.post(ENDPOINT, json=_body(), headers=_auth())

    assert response.status_code == 503


def test_provider_returns_json_array_returns_503(
    auth_client: TestClient,
    provider_text: Any,
) -> None:
    with provider_text("[1, 2, 3]"):
        response = auth_client.post(ENDPOINT, json=_body(), headers=_auth())

    assert response.status_code == 503


def test_provider_returns_blank_optimized_prompt_returns_503(
    auth_client: TestClient,
    provider_text: Any,
) -> None:
    with provider_text({**VALID_RESULT, "optimizedPrompt": "   "}):
        response = auth_client.post(ENDPOINT, json=_body(), headers=_auth())

    assert response.status_code == 503


def test_provider_transport_error_returns_503(auth_client: TestClient) -> None:
    def _boom(*_args: Any, **_kwargs: Any) -> Any:
        raise TimeoutError("timed out")

    with pytest.MonkeyPatch.context() as patch_ctx:
        patch_ctx.setattr("app.services.optimization._OpenAIService._create_response", _boom)
        response = auth_client.post(ENDPOINT, json=_body(), headers=_auth())

    assert response.status_code == 503
    assert response.json()["error"]["code"] == "service_unavailable"


def test_missing_api_key_returns_503_without_calling_provider(
    auth_client: TestClient,
) -> None:
    # The test settings carry no key, so the lazily built client refuses.
    response = auth_client.post(ENDPOINT, json=_body(), headers=_auth())

    assert response.status_code == 503
    assert response.json()["error"]["message"] == "The OpenAI provider is not configured."


def test_oversized_body_is_rejected_before_it_is_parsed(
    auth_client: TestClient,
) -> None:
    """A multi-megabyte body must not be buffered, parsed, or sent to the provider."""
    from app.api.routes.optimize import MAX_REQUEST_BODY_BYTES

    response = auth_client.post(
        ENDPOINT,
        # Deliberately not valid JSON: the size guard must fire before parsing.
        content=b"x" * (MAX_REQUEST_BODY_BYTES + 1),
        headers={**_auth(), "Content-Type": "application/json"},
    )

    assert response.status_code == 413
    body = response.json()
    assert body["error"]["code"] == "payload_too_large"
    assert "byte limit" in body["error"]["message"]


def test_oversized_body_does_not_need_a_valid_token(auth_client: TestClient) -> None:
    """The size guard runs before authentication, so it must not leak auth state."""
    from app.api.routes.optimize import MAX_REQUEST_BODY_BYTES

    response = auth_client.post(
        ENDPOINT,
        content=b"x" * (MAX_REQUEST_BODY_BYTES + 1),
        headers={"Content-Type": "application/json"},
    )

    assert response.status_code == 413


def test_a_normal_sized_body_is_not_rejected_by_the_size_guard(
    auth_client: TestClient,
    provider_text: Any,
) -> None:
    with provider_text(VALID_RESULT):
        response = auth_client.post(ENDPOINT, json=_body("x" * 4000), headers=_auth())

    assert response.status_code == 200


def test_other_routes_are_not_affected_by_the_size_guard(client: TestClient) -> None:
    assert client.get("/health").status_code == 200


def test_provider_payload_caps_output_tokens(
    auth_client: TestClient,
) -> None:
    """A hard output ceiling is what stops one request from running up a bill."""
    captured: dict[str, Any] = {}

    def _capture(_self: Any, payload: dict[str, Any]) -> Any:
        captured.update(payload)
        return _FakeProviderResponse(json.dumps(VALID_RESULT))

    with pytest.MonkeyPatch.context() as patch_ctx:
        patch_ctx.setattr(
            "app.services.optimization._OpenAIService._create_response",
            _capture,
        )
        auth_client.post(ENDPOINT, json=_body(), headers=_auth())

    assert captured["max_output_tokens"] == 2000
    assert captured["store"] is False


# ---------------------------------------------------------------------------
# Result shaping
# ---------------------------------------------------------------------------


def test_provider_warnings_become_validation_issues(
    auth_client: TestClient,
    provider_text: Any,
) -> None:
    with provider_text({**VALID_RESULT, "warnings": ["A URL was reformatted."]}):
        body = auth_client.post(ENDPOINT, json=_body(), headers=_auth()).json()

    assert body["validationStatus"] == "warnings"
    assert body["validationIssues"] == ["A URL was reformatted."]


def test_duplicate_and_blank_provider_items_are_dropped(
    auth_client: TestClient,
    provider_text: Any,
) -> None:
    with provider_text(
        {
            **VALID_RESULT,
            "changes": ["Tightened wording.", " Tightened wording. ", "", "   "],
            "preservedRequirements": ["Dark mode toggle", "Dark mode toggle"],
        }
    ):
        body = auth_client.post(ENDPOINT, json=_body(), headers=_auth()).json()

    assert body["changeSummary"] == ["Tightened wording."]
    assert body["preservedRequirements"] == ["Dark mode toggle"]


def test_control_characters_are_stripped_from_output(
    auth_client: TestClient,
    provider_text: Any,
) -> None:
    prompt = "Build a todo app."
    with provider_text({**VALID_RESULT, "optimizedPrompt": "Build a todo app.\x00 Done\x07."}):
        body = auth_client.post(ENDPOINT, json=_body(prompt), headers=_auth()).json()

    assert body["optimizedPrompt"] == "Build a todo app. Done."


def test_output_over_the_cap_is_shortened_and_flagged(
    settings: Any,
    provider_text: Any,
) -> None:
    tiny = replace(settings, max_output_chars=20)

    with TestClient(create_app(tiny)) as capped:
        with provider_text({**VALID_RESULT, "optimizedPrompt": "y" * 100}):
            with pytest.MonkeyPatch.context() as patch_ctx:
                patch_ctx.setattr(
                    "app.core.security.verify_id_token",
                    lambda _token: {"uid": "user-1"},
                )
                body = capped.post(ENDPOINT, json=_body("y" * 10), headers=_auth()).json()

    assert len(body["optimizedPrompt"]) == 20
    assert body["validationStatus"] == "warnings"
    assert any("output limit" in issue for issue in body["validationIssues"])


def test_counts_describe_the_shortened_prompt_not_the_long_one(
    settings: Any,
    provider_text: Any,
) -> None:
    from app.services.tokens import count_tokens

    tiny = replace(settings, max_output_chars=20)

    with TestClient(create_app(tiny)) as capped:
        with provider_text({**VALID_RESULT, "optimizedPrompt": "y" * 100}):
            with pytest.MonkeyPatch.context() as patch_ctx:
                patch_ctx.setattr(
                    "app.core.security.verify_id_token",
                    lambda _token: {"uid": "user-1"},
                )
                body = capped.post(ENDPOINT, json=_body("y" * 10), headers=_auth()).json()

    assert body["optimizedTokenCount"] == count_tokens(body["optimizedPrompt"], "chatgpt").tokens  # type: ignore[union-attr]


def test_an_unchanged_prompt_reports_zero_savings() -> None:
    """Returning the original is allowed; it must not be reported as a saving."""
    prompt = "Explain X in one sentence."
    service = build_optimization_service()
    request = OptimizationRequest(prompt=prompt, targetModel="chatgpt", mode="concise")

    result = service._shape({**VALID_RESULT, "optimizedPrompt": prompt}, request)

    assert result.tokensSaved == 0
    assert result.reductionPercent == 0.0
    assert result.tokenCountMethod == "estimated"


def test_an_unchanged_prompt_has_no_saving_for_a_non_chatgpt_target() -> None:
    """Nothing changed, and there is no counter, so every number stays absent."""
    prompt = "Explain X in one sentence."
    service = build_optimization_service()
    request = OptimizationRequest(prompt=prompt, targetModel="claude", mode="concise")

    result = service._shape({**VALID_RESULT, "optimizedPrompt": prompt}, request)

    assert result.tokensSaved is None
    assert result.reductionPercent is None
    assert result.tokenCountMethod is None
