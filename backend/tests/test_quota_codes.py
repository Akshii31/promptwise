"""Distinct error codes for quota exhaustion versus a burst rate limit.

All three failure modes answer 429, so the JSON body's ``error.code`` is the only
thing that tells the client whether to say "slow down", "you are out for the month",
or "the whole service is out". These tests pin those three codes independently, and
that a refused request consumes neither counter.
"""

from __future__ import annotations

from dataclasses import replace
from unittest.mock import patch

from fastapi.testclient import TestClient

from app.core.quota import current_period
from app.main import create_app
from tests.support import ENDPOINT, FAKE_ID_TOKEN, VALID_RESULT


def _auth(token: str = FAKE_ID_TOKEN) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def _body(prompt: str = "Build a React todo app.") -> dict[str, str]:
    return {"prompt": prompt, "targetModel": "chatgpt", "mode": "concise"}


def _patch_auth(uid: str = "user-1"):
    """The auth seam every route test patches, so no real token is needed."""
    return patch(
        "app.core.security.verify_id_token",
        return_value={"uid": uid, "aud": "promptwise-test"},
    )


def _client(settings, **overrides) -> TestClient:
    configured = replace(
        settings,
        rate_limit_per_user=0,
        rate_limit_per_ip=0,
        quota_backend="memory",
        **overrides,
    )
    return TestClient(create_app(configured))


def test_exhaustion_reports_a_quota_code_not_rate_limited(settings, provider_text) -> None:
    with _client(settings, quota_monthly_limit=1) as client:
        with _patch_auth():
            with provider_text(VALID_RESULT):
                client.post(ENDPOINT, json=_body(), headers=_auth())
                rejected = client.post(ENDPOINT, json=_body(), headers=_auth())

    assert rejected.status_code == 429
    assert rejected.json()["error"]["code"] == "quota_exceeded"


def test_global_cap_is_reported_separately(settings, provider_text) -> None:
    with _client(
        settings, quota_monthly_limit=100, quota_global_monthly_limit=1
    ) as client:
        with _patch_auth():
            with provider_text(VALID_RESULT):
                first = client.post(ENDPOINT, json=_body(), headers=_auth())
                rejected = client.post(ENDPOINT, json=_body(), headers=_auth())

    assert first.status_code == 200
    assert rejected.status_code == 429
    assert rejected.json()["error"]["code"] == "global_quota_exceeded"
    # The message must not imply the user can fix it by waiting a moment.
    assert "month" in rejected.json()["error"]["message"].lower()


def test_global_cap_rejection_consumes_no_slot(settings, provider_text) -> None:
    """A refused request must leave both counters untouched."""
    with _client(
        settings, quota_monthly_limit=100, quota_global_monthly_limit=1
    ) as client:
        with _patch_auth():
            with provider_text(VALID_RESULT) as provider:
                client.post(ENDPOINT, json=_body(), headers=_auth())
                client.post(ENDPOINT, json=_body(), headers=_auth())

        store = client.app.state.quota_store
        period = current_period()
        assert store.total_used(period) == 1
        assert store.used("user-1", period) == 1
        # The provider was called once, not twice.
        assert provider.call_count == 1


def test_a_rate_limit_rejection_still_says_rate_limited(settings) -> None:
    """The new codes must not swallow the ordinary burst limit."""
    configured = replace(
        settings,
        rate_limit_per_user=1,
        rate_limit_per_ip=0,
        quota_monthly_limit=0,
        quota_backend="memory",
    )
    with TestClient(create_app(configured)) as client:
        with _patch_auth():
            client.post(ENDPOINT, json=_body(), headers=_auth())
            rejected = client.post(ENDPOINT, json=_body(), headers=_auth())

    assert rejected.status_code == 429
    assert rejected.json()["error"]["code"] == "rate_limited"


def test_a_quota_rejection_never_echoes_the_prompt(settings, provider_text) -> None:
    """The new error paths must not leak prompt text either."""
    secret = "my private travel itinerary for Lisbon"
    with _client(settings, quota_monthly_limit=1) as client:
        with _patch_auth():
            with provider_text(VALID_RESULT):
                client.post(ENDPOINT, json=_body(secret), headers=_auth())
                rejected = client.post(ENDPOINT, json=_body(secret), headers=_auth())

    assert rejected.status_code == 429
    assert secret not in rejected.text
