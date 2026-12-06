"""Tests for request rate limiting.

Two separate guarantees are under test:

* the per-user limit protects the **paid provider call**, so a rejected request
  must never reach the provider;
* the per-IP limit runs **before authentication**, so an unauthenticated flood
  cannot make token verification do work.

The limiter is in memory and per process. These tests exercise one process, which
is exactly what each ``client`` fixture builds.
"""

from __future__ import annotations

from dataclasses import replace

import pytest
from fastapi.testclient import TestClient

from app.core.ratelimit import SlidingWindowLimiter
from app.main import create_app
from tests.support import ENDPOINT, FAKE_ID_TOKEN, VALID_RESULT


def _auth(token: str = FAKE_ID_TOKEN) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def _body() -> dict[str, str]:
    return {"prompt": "Build a React todo app.", "targetModel": "chatgpt", "mode": "concise"}


# ---------------------------------------------------------------------------
# The limiter itself
# ---------------------------------------------------------------------------


class FakeClock:
    """A clock the test advances by hand, so window expiry is deterministic."""

    def __init__(self) -> None:
        self.now = 1000.0

    def __call__(self) -> float:
        return self.now

    def advance(self, seconds: float) -> None:
        self.now += seconds


def test_allows_up_to_the_limit_then_blocks() -> None:
    clock = FakeClock()
    limiter = SlidingWindowLimiter(limit=3, window_seconds=60, clock=clock)

    decisions = [limiter.check("user:a") for _ in range(4)]

    assert [d.allowed for d in decisions] == [True, True, True, False]
    assert decisions[-1].remaining == 0


def test_remaining_decreases_as_the_budget_is_used() -> None:
    limiter = SlidingWindowLimiter(limit=3, window_seconds=60, clock=FakeClock())

    assert limiter.check("k").remaining == 2
    assert limiter.check("k").remaining == 1
    assert limiter.check("k").remaining == 0


def test_reports_a_retry_after_within_the_window() -> None:
    clock = FakeClock()
    limiter = SlidingWindowLimiter(limit=1, window_seconds=60, clock=clock)

    limiter.check("k")
    clock.advance(15)
    decision = limiter.check("k")

    assert decision.allowed is False
    # 45 seconds remain in the window; never zero, so a client cannot busy-loop.
    assert decision.retry_after == 45


def test_the_window_slides_rather_than_resetting_all_at_once() -> None:
    clock = FakeClock()
    limiter = SlidingWindowLimiter(limit=2, window_seconds=60, clock=clock)

    assert limiter.check("k").allowed
    clock.advance(30)
    assert limiter.check("k").allowed
    # The budget is full again only once the *oldest* hit expires.
    assert limiter.check("k").allowed is False

    clock.advance(31)
    assert limiter.check("k").allowed is True


def test_keys_are_independent() -> None:
    limiter = SlidingWindowLimiter(limit=1, window_seconds=60, clock=FakeClock())

    assert limiter.check("user:a").allowed
    assert limiter.check("user:a").allowed is False
    # A different user must not be punished for another user's traffic.
    assert limiter.check("user:b").allowed


def test_tracking_stays_bounded_under_many_keys() -> None:
    """A limiter is itself a DoS target: unbounded keys would leak memory."""
    clock = FakeClock()
    limiter = SlidingWindowLimiter(limit=1, window_seconds=10, max_keys=10, clock=clock)

    for index in range(500):
        limiter.check(f"user:{index}")
        clock.advance(1)

    assert len(limiter._hits) <= 10


def test_evicts_an_expired_key_before_touching_a_live_one() -> None:
    """Expired keys are free to drop, so they go first."""
    clock = FakeClock()
    limiter = SlidingWindowLimiter(limit=5, window_seconds=10, max_keys=2, clock=clock)

    limiter.check("expired")
    clock.advance(20)  # past the 10s window: "expired" is now stale
    limiter.check("live")
    limiter.check("newcomer")  # forces eviction

    assert "expired" not in limiter._hits
    assert "live" in limiter._hits
    assert "newcomer" in limiter._hits


def test_when_nothing_is_stale_it_evicts_the_least_recently_seen() -> None:
    """With every key live, the safest thing to lose is the quietest one."""
    clock = FakeClock()
    limiter = SlidingWindowLimiter(limit=5, window_seconds=100, max_keys=2, clock=clock)

    limiter.check("quietest")
    clock.advance(10)
    limiter.check("busiest")
    clock.advance(10)
    limiter.check("newcomer")  # forces eviction while all three are live

    assert "quietest" not in limiter._hits
    assert "busiest" in limiter._hits
    assert "newcomer" in limiter._hits


def test_reset_forgets_every_key() -> None:
    limiter = SlidingWindowLimiter(limit=1, window_seconds=60, clock=FakeClock())
    limiter.check("k")

    limiter.reset()

    assert limiter.check("k").allowed is True


@pytest.mark.parametrize(("limit", "window"), [(0, 60), (1, 0)])
def test_rejects_a_nonsensical_configuration(limit: int, window: int) -> None:
    with pytest.raises(ValueError):
        SlidingWindowLimiter(limit=limit, window_seconds=window)


# ---------------------------------------------------------------------------
# Per-user limit: protects the paid provider call
# ---------------------------------------------------------------------------


def test_user_limit_returns_429_and_never_reaches_the_provider(
    settings,
    provider_text,
) -> None:
    """The whole point of the limit: a rejected request costs no provider tokens."""
    limited = replace(settings, rate_limit_per_user=2, rate_limit_per_ip=0)

    with TestClient(create_app(limited)) as client:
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

    body = third.json()
    assert body["error"]["code"] == "rate_limited"
    # The provider was called exactly twice: the rejected request never got there.
    assert provider.call_count == 2


def test_user_limit_sends_retry_after(settings, provider_text) -> None:
    limited = replace(settings, rate_limit_per_user=1, rate_limit_per_ip=0)

    with TestClient(create_app(limited)) as client:
        with pytest.MonkeyPatch.context() as patch_ctx:
            patch_ctx.setattr(
                "app.core.security.verify_id_token",
                lambda _token: {"uid": "user-1", "aud": "promptwise-test"},
            )
            with provider_text(VALID_RESULT):
                client.post(ENDPOINT, json=_body(), headers=_auth())
                rejected = client.post(ENDPOINT, json=_body(), headers=_auth())

    assert rejected.status_code == 429
    retry_after = int(rejected.headers["Retry-After"])
    assert 1 <= retry_after <= limited.rate_limit_per_user_window


def test_one_user_exhausting_their_budget_does_not_affect_another(
    settings,
    provider_text,
) -> None:
    limited = replace(settings, rate_limit_per_user=1, rate_limit_per_ip=0)

    with TestClient(create_app(limited)) as client:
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


def test_user_limit_does_not_consume_budget_for_unauthenticated_requests(
    settings,
    provider_text,
) -> None:
    """A rejected login must not burn the real user's window."""
    limited = replace(settings, rate_limit_per_user=1, rate_limit_per_ip=0)

    with TestClient(create_app(limited)) as client:
        with pytest.MonkeyPatch.context() as patch_ctx:
            patch_ctx.setattr(
                "app.core.security.verify_id_token",
                lambda _token: {"uid": "user-1", "aud": "promptwise-test"},
            )
            with provider_text(VALID_RESULT):
                for _ in range(3):
                    assert client.post(ENDPOINT, json=_body()).status_code == 401
                assert client.post(ENDPOINT, json=_body(), headers=_auth()).status_code == 200


def test_user_limit_can_be_disabled(settings, provider_text) -> None:
    unlimited = replace(settings, rate_limit_per_user=0, rate_limit_per_ip=0)

    with TestClient(create_app(unlimited)) as client:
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


# ---------------------------------------------------------------------------
# Per-IP limit: runs before authentication
# ---------------------------------------------------------------------------


def test_ip_limit_rejects_before_authentication(settings) -> None:
    """No token is presented, yet the flood is stopped at the ASGI layer.

    A 429 rather than a 401 proves routing and auth were never reached.
    """
    limited = replace(settings, rate_limit_per_ip=3, rate_limit_per_user=0)

    with TestClient(create_app(limited)) as client:
        statuses = [client.post(ENDPOINT, json=_body()).status_code for _ in range(4)]

    assert statuses[:3] == [401, 401, 401]
    assert statuses[3] == 429


def test_ip_limit_sends_retry_after(settings) -> None:
    limited = replace(settings, rate_limit_per_ip=1, rate_limit_per_user=0)

    with TestClient(create_app(limited)) as client:
        client.post(ENDPOINT, json=_body())
        rejected = client.post(ENDPOINT, json=_body())

    assert rejected.status_code == 429
    assert rejected.json()["error"]["code"] == "rate_limited"
    assert int(rejected.headers["Retry-After"]) >= 1


def test_ip_limit_ignores_cors_preflights(settings) -> None:
    """A browser's preflight must not consume a real user's budget."""
    limited = replace(settings, rate_limit_per_ip=2, rate_limit_per_user=0)
    origin = "chrome-extension://abcdefghijklmnopabcdefghijklmnop"

    with TestClient(create_app(limited)) as client:
        for _ in range(5):
            preflight = client.options(
                ENDPOINT,
                headers={
                    "Origin": origin,
                    "Access-Control-Request-Method": "POST",
                },
            )
            assert preflight.status_code == 200

        # The budget is still intact afterwards.
        assert client.post(ENDPOINT, json=_body()).status_code == 401


def test_ip_limit_can_be_disabled(settings) -> None:
    unlimited = replace(settings, rate_limit_per_ip=0, rate_limit_per_user=0)

    with TestClient(create_app(unlimited)) as client:
        statuses = {client.post(ENDPOINT, json=_body()).status_code for _ in range(10)}

    assert statuses == {401}


def test_rate_limit_response_carries_cors_headers(settings) -> None:
    """Without these the extension sees a network error, not a readable 429."""
    limited = replace(settings, rate_limit_per_ip=1, rate_limit_per_user=0)
    origin = "chrome-extension://abcdefghijklmnopabcdefghijklmnop"

    with TestClient(create_app(limited)) as client:
        client.post(ENDPOINT, json=_body(), headers={"Origin": origin})
        rejected = client.post(ENDPOINT, json=_body(), headers={"Origin": origin})

    assert rejected.status_code == 429
    assert rejected.headers.get("access-control-allow-origin") == origin


def test_rate_limit_message_never_echoes_prompt_text(settings, provider_text) -> None:
    limited = replace(settings, rate_limit_per_user=1, rate_limit_per_ip=0)
    secret = "my private travel itinerary for Lisbon"

    with TestClient(create_app(limited)) as client:
        with pytest.MonkeyPatch.context() as patch_ctx:
            patch_ctx.setattr(
                "app.core.security.verify_id_token",
                lambda _token: {"uid": "user-1", "aud": "promptwise-test"},
            )
            with provider_text(VALID_RESULT):
                client.post(ENDPOINT, json={**_body(), "prompt": secret}, headers=_auth())
                rejected = client.post(
                    ENDPOINT, json={**_body(), "prompt": secret}, headers=_auth()
                )

    assert rejected.status_code == 429
    assert secret not in rejected.text
