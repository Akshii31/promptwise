"""Protected-detail detection, and the cloud retry / exact-original fallback.

The contract under test:

* a rewrite that drops a number, a constraint word, code, a URL or a placeholder is
  caught before the user sees it;
* one retry is attempted, and the retry instruction names only fixed categories;
* if the retry is still unsafe, the user gets *their own prompt*, unchanged, with a
  flag and zero tokens saved;
* a fallback is a successful response, not an error, so the client never retries it.

Findings and logs are asserted to be content-free: a category label like ``number``
must never be replaced by the value, and no prompt text may reach the log.
"""

from __future__ import annotations

import io
import json
import logging
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app.services.protection import find_lost_content
from tests.fakes import _FakeProviderResponse
from tests.support import ENDPOINT, FAKE_ID_TOKEN, VALID_RESULT

PROMPT = (
    "Deploy the api to https://api.example.com/v2 and set retries to 5. "
    "You must never print the token `sk-live-abc`. Use {{ENV}} placeholders."
)


def _body(prompt: str = PROMPT) -> dict[str, Any]:
    return {"prompt": prompt, "targetModel": "chatgpt", "mode": "concise"}


def _auth() -> dict[str, str]:
    return {"Authorization": f"Bearer {FAKE_ID_TOKEN}"}


def _responses(*prompts: str) -> Any:
    """A provider seam that returns each candidate in turn, in order."""
    queue = [
        _FakeProviderResponse(json.dumps({**VALID_RESULT, "optimizedPrompt": text}))
        for text in prompts
    ]
    calls: list[dict[str, Any]] = []

    def _fake(_self: Any, payload: dict[str, Any]) -> Any:
        calls.append(payload)
        if not queue:
            raise AssertionError("provider called more times than expected")
        return queue.pop(0)

    _fake.calls = calls  # type: ignore[attr-defined]
    return _fake


# ---------------------------------------------------------------------------
# Detection
# ---------------------------------------------------------------------------


def test_a_faithful_rewrite_loses_nothing() -> None:
    candidate = (
        "Deploy the api to https://api.example.com/v2 and set retries to 5. "
        "You must never print the token `sk-live-abc`. Use {{ENV}} placeholders."
    )
    assert find_lost_content(PROMPT, candidate) == []


def test_a_dropped_number_is_reported_without_the_value() -> None:
    lost = find_lost_content("Set retries to 5 and a timeout of 30.", "Set retries to 3.")

    assert "number" in lost
    # The label must be the category, not the digits: the values here are "3"/"30",
    # and neither may appear in what is returned.
    assert all("30" not in item and "3" != item for item in lost)


def test_dropping_one_of_two_identical_numbers_is_caught() -> None:
    """A multiset, not a set: "5" twice cannot quietly become "5" once."""
    assert "number" in find_lost_content("retries 5, timeout 5", "retries 5")


def test_a_dropped_constraint_is_named_from_the_fixed_list() -> None:
    assert "constraint 'never'" in find_lost_content(
        "You must never delete files.", "Delete files when needed."
    )


def test_dropped_code_url_and_placeholder_are_each_reported_once() -> None:
    lost = find_lost_content(PROMPT, "Deploy it and don't print the token.")

    assert "inline code" in lost
    assert "URL" in lost
    assert "placeholder" in lost
    # One finding per category, however many spans of that kind were dropped.
    assert lost.count("inline code") == 1


def test_a_rewrite_that_only_shortens_wording_is_allowed() -> None:
    """Ordinary tightening must not be mistaken for a lost requirement."""
    assert find_lost_content("Please make this shorter.", "Make this shorter.") == []


# ---------------------------------------------------------------------------
# Retry
# ---------------------------------------------------------------------------


def test_a_safe_first_rewrite_is_not_retried(
    auth_client: TestClient,
) -> None:
    fake = _responses("Deploy the api to https://api.example.com/v2 and set retries to 5. "
                      "You must never print the token `sk-live-abc`. Use {{ENV}} placeholders.")

    with pytest.MonkeyPatch.context() as patch_ctx:
        patch_ctx.setattr("app.services.optimization._OpenAIService._create_response", fake)
        response = auth_client.post(ENDPOINT, json=_body(), headers=_auth())

    assert response.status_code == 200
    assert response.json()["fallbackUsed"] is False
    assert len(fake.calls) == 1


def test_an_unsafe_rewrite_is_retried_once_with_category_labels_only(
    auth_client: TestClient,
) -> None:
    safe = (
        "Deploy the api to https://api.example.com/v2 and set retries to 5. "
        "You must never print the token `sk-live-abc`. Use {{ENV}} placeholders."
    )
    fake = _responses("Deploy the api with some retries.", safe)

    with pytest.MonkeyPatch.context() as patch_ctx:
        patch_ctx.setattr("app.services.optimization._OpenAIService._create_response", fake)
        response = auth_client.post(ENDPOINT, json=_body(), headers=_auth())

    assert response.status_code == 200
    body = response.json()
    assert body["fallbackUsed"] is False
    assert body["optimizedPrompt"] == safe
    assert len(fake.calls) == 2

    # The correction names the missing categories, and adds nothing from the prompt.
    # (The prompt itself is in the retry input by design — this checks the added line.)
    retry_input = json.dumps(fake.calls[1]["input"])
    correction_line = retry_input.split("Your previous attempt dropped:")[1].split("\\n")[0]
    assert "number" in correction_line
    assert "inline code" in correction_line
    for secret in ("sk-live-abc", "api.example.com", "ENV", "retries"):
        assert secret not in correction_line


# ---------------------------------------------------------------------------
# Fallback
# ---------------------------------------------------------------------------


def test_a_still_unsafe_retry_returns_the_exact_original(
    auth_client: TestClient,
) -> None:
    fake = _responses("First try, missing detail.", "Second try, still missing detail.")

    with pytest.MonkeyPatch.context() as patch_ctx:
        patch_ctx.setattr("app.services.optimization._OpenAIService._create_response", fake)
        response = auth_client.post(ENDPOINT, json=_body(), headers=_auth())

    # A fallback is a success: returning 200 means the extension will not retry it.
    assert response.status_code == 200
    body = response.json()
    assert body["fallbackUsed"] is True
    assert body["optimizedPrompt"] == PROMPT
    assert body["tokensSaved"] == 0
    assert body["originalTokenCount"] is None
    assert body["optimizedTokenCount"] is None
    assert body["changeSummary"] == []
    assert body["validationStatus"] == "warnings"
    assert any("unchanged" in issue for issue in body["validationIssues"])
    assert len(fake.calls) == 2


def test_the_fallback_returns_the_users_prompt_and_nothing_from_the_model(
    auth_client: TestClient,
) -> None:
    """The body is the user's own prompt, so the model's text must not appear."""
    fake = _responses(
        "MODEL-DRAFT-ONE sk-live-abc.",
        "MODEL-DRAFT-TWO sk-live-abc.",
    )

    with pytest.MonkeyPatch.context() as patch_ctx:
        patch_ctx.setattr("app.services.optimization._OpenAIService._create_response", fake)
        response = auth_client.post(ENDPOINT, json=_body(), headers=_auth())

    body = response.json()
    assert body["optimizedPrompt"] == PROMPT
    text = json.dumps(body)
    assert "MODEL-DRAFT-ONE" not in text
    assert "MODEL-DRAFT-TWO" not in text


def test_fallback_logs_no_prompt_text(auth_client: TestClient) -> None:
    """The retry path is new logging surface, so it has to be checked too."""
    buffer = io.StringIO()
    handler = logging.StreamHandler(buffer)
    handler.setLevel(logging.DEBUG)
    fake = _responses("missing everything.", "still missing everything.")

    with pytest.MonkeyPatch.context() as patch_ctx:
        patch_ctx.setattr("app.services.optimization._OpenAIService._create_response", fake)
        logging.getLogger().addHandler(handler)
        try:
            auth_client.post(ENDPOINT, json=_body(), headers=_auth())
        finally:
            logging.getLogger().removeHandler(handler)

    assert "sk-live-abc" not in buffer.getvalue()
    assert "api.example.com" not in buffer.getvalue()
    # The log still says what happened, in content-free terms.
    assert "retrying once" in buffer.getvalue()
    # Findings are categories, never values.
    assert "number" not in buffer.getvalue()


def test_a_dropped_detail_without_a_retry_budget_is_not_an_error(
    auth_client: TestClient,
) -> None:
    """A failed retry call must surface as unavailable, not as a silent fallback."""
    calls: list[int] = []

    def _fake(_self: Any, payload: dict[str, Any]) -> Any:
        calls.append(1)
        if len(calls) == 1:
            return _FakeProviderResponse(
                json.dumps({**VALID_RESULT, "optimizedPrompt": "Nothing kept."})
            )
        raise TimeoutError("timed out")

    with pytest.MonkeyPatch.context() as patch_ctx:
        patch_ctx.setattr("app.services.optimization._OpenAIService._create_response", _fake)
        response = auth_client.post(ENDPOINT, json=_body(), headers=_auth())

    assert response.status_code == 503
    assert response.json()["error"]["code"] == "service_unavailable"
