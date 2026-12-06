"""Tests for the monthly quota at the HTTP layer.

Three behaviours matter, and each one is a way to get this wrong:

* an over-quota request must never reach the paid provider;
* a failed provider call must refund the slot, so the user is not charged for a
  rewrite they never received;
* an over-length prompt (rejected before the provider) must also refund.
"""

from __future__ import annotations

from dataclasses import replace

import pytest
from fastapi.testclient import TestClient

from app.main import create_app
from tests.support import ENDPOINT, FAKE_ID_TOKEN, VALID_RESULT


def _auth(token: str = FAKE_ID_TOKEN) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def _body(prompt: str = "Build a React todo app.") -> dict[str, str]:
    return {"prompt": prompt, "targetModel": "chatgpt", "mode": "concise"}


def _client_with_quota(settings, limit: int) -> TestClient:
    """A client limited only by quota, with the other guards out of the way."""
    configured = replace(
        settings,
        quota_monthly_limit=limit,
        rate_limit_per_user=0,
        rate_limit_per_ip=0,
        quota_backend="memory",
    )
    return TestClient(create_app(configured))


def test_quota_exhaustion_returns_429_and_never_reaches_the_provider(
    settings,
    provider_text,
) -> None:
    with _client_with_quota(settings, limit=2) as client:
        with pytest.MonkeyPatch.context() as patch_ctx:
            patch_ctx.setattr(
                "app.core.security.verify_id_token",
                lambda _token: {"uid": "user-1", "aud": "promptwise-test"},
            )
            with provider_text(VALID_RESULT) as provider:
                first = client.post(ENDPOINT, json=_body(), headers=_auth())
                second = client.post(ENDPOINT, json=_body(), headers=_auth())
                third = client.post(ENDPOINT, json=_body(), headers=_auth())

    assert first.status_code == 200
    assert second.status_code == 200
    assert third.status_code == 429
    # The over-quota request cost nothing.
    assert provider.call_count == 2


def test_quota_message_tells_the_user_their_limit(settings, provider_text) -> None:
    with _client_with_quota(settings, limit=1) as client:
        with pytest.MonkeyPatch.context() as patch_ctx:
            patch_ctx.setattr(
                "app.core.security.verify_id_token",
                lambda _token: {"uid": "user-1", "aud": "promptwise-test"},
            )
            with provider_text(VALID_RESULT):
                client.post(ENDPOINT, json=_body(), headers=_auth())
                rejected = client.post(ENDPOINT, json=_body(), headers=_auth())

    message = rejected.json()["error"]["message"]
    assert "Monthly limit of 1" in message
    assert "Resets at" in message
    assert rejected.headers["Retry-After"] == "3600"


def test_a_failed_provider_call_refunds_the_slot(settings) -> None:
    """The user must not be charged for a rewrite that never arrived."""
    with _client_with_quota(settings, limit=1) as client:
        with pytest.MonkeyPatch.context() as patch_ctx:
            patch_ctx.setattr(
                "app.core.security.verify_id_token",
                lambda _token: {"uid": "user-1", "aud": "promptwise-test"},
            )
            # First call: the provider fails, so the slot is refunded.
            failed = client.post(ENDPOINT, json=_body(), headers=_auth())
            assert failed.status_code == 503

            store = client.app.state.quota_store
            from app.core.quota import current_period

            assert store.used("user-1", current_period()) == 0


def test_an_over_length_prompt_refunds_the_slot(settings) -> None:
    """Rejected before the provider: it must not consume the monthly allowance."""
    with _client_with_quota(settings, limit=1) as client:
        with pytest.MonkeyPatch.context() as patch_ctx:
            patch_ctx.setattr(
                "app.core.security.verify_id_token",
                lambda _token: {"uid": "user-1", "aud": "promptwise-test"},
            )
            too_long = client.post(ENDPOINT, json=_body("x" * 4001), headers=_auth())
            assert too_long.status_code == 422

            from app.core.quota import current_period

            assert client.app.state.quota_store.used("user-1", current_period()) == 0


def test_unauthenticated_requests_do_not_consume_quota(settings) -> None:
    with _client_with_quota(settings, limit=1) as client:
        for _ in range(3):
            assert client.post(ENDPOINT, json=_body()).status_code == 401

        from app.core.quota import current_period

        # Nothing was keyed on a synthetic identity.
        assert client.app.state.quota_store.used("user-1", current_period()) == 0


def test_quota_is_per_user(settings, provider_text) -> None:
    with _client_with_quota(settings, limit=1) as client:
        with pytest.MonkeyPatch.context() as patch_ctx:
            patch_ctx.setattr(
                "app.core.security.verify_id_token",
                lambda token: {
                    "uid": "user-a" if token.endswith("a") else "user-b",
                    "aud": "promptwise-test",
                },
            )
            with provider_text(VALID_RESULT):
                assert client.post(ENDPOINT, json=_body(), headers=_auth("tok-a")).status_code == 200
                assert client.post(ENDPOINT, json=_body(), headers=_auth("tok-a")).status_code == 429
                assert client.post(ENDPOINT, json=_body(), headers=_auth("tok-b")).status_code == 200


def test_quota_can_be_disabled(settings, provider_text) -> None:
    with _client_with_quota(settings, limit=0) as client:
        with pytest.MonkeyPatch.context() as patch_ctx:
            patch_ctx.setattr(
                "app.core.security.verify_id_token",
                lambda _token: {"uid": "user-1", "aud": "promptwise-test"},
            )
            with provider_text(VALID_RESULT):
                statuses = {
                    client.post(ENDPOINT, json=_body(), headers=_auth()).status_code
                    for _ in range(5)
                }

    assert statuses == {200}
    # No store is created at all, so "disabled" cannot be mistaken for "unlimited".
    assert client.app.state.quota_store is None


def test_quota_message_never_echoes_prompt_text(settings, provider_text) -> None:
    secret = "my private travel itinerary for Lisbon"
    with _client_with_quota(settings, limit=1) as client:
        with pytest.MonkeyPatch.context() as patch_ctx:
            patch_ctx.setattr(
                "app.core.security.verify_id_token",
                lambda _token: {"uid": "user-1", "aud": "promptwise-test"},
            )
            with provider_text(VALID_RESULT):
                client.post(ENDPOINT, json=_body(secret), headers=_auth())
                rejected = client.post(ENDPOINT, json=_body(secret), headers=_auth())

    assert rejected.status_code == 429
    assert secret not in rejected.text
