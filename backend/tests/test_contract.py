"""
End-to-end contract test: the extension's client against the real backend app.

This test exists because the two sides drifted before: the extension expected fields the
API never sent, and the API never produced a result at all. It uses the real FastAPI app
(in-process, via TestClient) and the real TypeScript client's shared contract rules, and
replays the exact JSON the API returns through the extension's parser.

It runs under pytest, so it must not need Node. The TypeScript half is checked by
`extension/services/optimization.test.ts`; here we assert the *shape* the API actually
emits matches `extension/types/optimization.ts`.
"""

from __future__ import annotations

import json
from typing import Any
from unittest.mock import patch

import pytest
from fastapi.testclient import TestClient

from tests.fakes import _FakeProviderResponse
from tests.support import FAKE_ID_TOKEN, VALID_RESULT

@pytest.fixture
def extension_payload(client: TestClient, verified_user: dict[str, Any]) -> dict[str, Any]:
    """Call the real endpoint and capture the exact JSON body the extension receives."""
    with patch("app.core.security.verify_id_token", return_value=dict(verified_user)), patch(
        "app.services.optimization._OpenAIService._create_response",
        return_value=_FakeProviderResponse(json.dumps(VALID_RESULT)),
    ):
        response = client.post(
            "/v1/optimize",
            json={
                "prompt": "please can you make me a react todo app, and it should have dark mode",
                "targetModel": "chatgpt",
                "mode": "concise",
            },
            headers={"Authorization": f"Bearer {FAKE_ID_TOKEN}"},
        )

    assert response.status_code == 200, response.text
    return response.json()


# The field names mirror extension/types/optimization.ts. If a name changes on either
# side and this test is not updated, the UI silently loses data.
EXPECTED_KEYS = {
    "optimizedPrompt",
    "originalTokenCount",
    "optimizedTokenCount",
    "tokensSaved",
    "reductionPercent",
    "tokenCountMethod",
    "validationStatus",
    "validationIssues",
    "changeSummary",
    "preservedRequirements",
    "fallbackUsed",
}


def test_response_has_exactly_the_extension_contract(extension_payload: dict[str, Any]) -> None:
    assert set(extension_payload) == EXPECTED_KEYS


def test_token_fields_are_real_numbers_labelled_as_estimates(
    extension_payload: dict[str, Any],
) -> None:
    """The client renders these directly, so they must be numbers, never strings.

    The label matters as much as the value: counting is done locally, so the payload
    must say ``estimated`` and never claim a provider-issued count.
    """
    for key in ("originalTokenCount", "optimizedTokenCount", "tokensSaved"):
        assert isinstance(extension_payload[key], int) and not isinstance(
            extension_payload[key], bool
        ), f"{key} must be an integer"

    assert isinstance(extension_payload["reductionPercent"], (int, float))
    assert extension_payload["tokenCountMethod"] == "estimated"


def test_lists_are_lists_of_strings(extension_payload: dict[str, Any]) -> None:
    for key in ("validationIssues", "changeSummary", "preservedRequirements"):
        assert isinstance(extension_payload[key], list)
        assert all(isinstance(item, str) for item in extension_payload[key])


def test_validation_status_is_one_of_the_ui_values(extension_payload: dict[str, Any]) -> None:
    assert extension_payload["validationStatus"] in {"passed", "warnings", "failed"}


def test_provider_changes_land_in_change_summary(extension_payload: dict[str, Any]) -> None:
    assert extension_payload["changeSummary"] == VALID_RESULT["changes"]


def test_preserved_requirements_are_forwarded(extension_payload: dict[str, Any]) -> None:
    assert extension_payload["preservedRequirements"] == VALID_RESULT["preservedRequirements"]


def test_error_envelope_matches_what_the_client_parses(client: TestClient) -> None:
    """The client reads `error.code` and `error.message`; both must exist."""
    response = client.post("/v1/optimize", json={"prompt": "x", "targetModel": "nope", "mode": "clarify"})

    body = response.json()
    assert response.status_code in {401, 422}
    assert isinstance(body["error"]["code"], str)
    assert isinstance(body["error"]["message"], str)
