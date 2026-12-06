"""Tests for the monthly quota store.

The interesting properties are arithmetic (period boundaries), concurrency (two
callers cannot both take the last slot) and persistence (a restart must not hand
everyone a fresh allowance).
"""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Iterator

import pytest

from app.core.quota import (
    InMemoryQuotaStore,
    SqliteQuotaStore,
    build_quota_store,
    current_period,
    next_period_start,
)


# ---------------------------------------------------------------------------
# Period arithmetic
# ---------------------------------------------------------------------------


def test_period_is_a_utc_calendar_month() -> None:
    assert current_period(datetime(2026, 11, 28, tzinfo=timezone.utc)) == "2026-11"
    assert current_period(datetime(2026, 1, 1, tzinfo=timezone.utc)) == "2026-01"


def test_next_period_start_handles_a_year_boundary() -> None:
    assert next_period_start(datetime(2026, 12, 15, tzinfo=timezone.utc)) == datetime(
        2027, 1, 1, tzinfo=timezone.utc
    )


def test_next_period_start_handles_february_in_a_leap_year() -> None:
    # Adding 30 days would get this wrong; month arithmetic cannot.
    assert next_period_start(datetime(2028, 2, 10, tzinfo=timezone.utc)) == datetime(
        2028, 3, 1, tzinfo=timezone.utc
    )
    assert next_period_start(datetime(2026, 2, 10, tzinfo=timezone.utc)) == datetime(
        2026, 3, 1, tzinfo=timezone.utc
    )


# ---------------------------------------------------------------------------
# In-memory store
# ---------------------------------------------------------------------------


def test_allows_up_to_the_limit_then_refuses() -> None:
    store = InMemoryQuotaStore()

    results = [store.consume("u1", 2, "2026-11") for _ in range(3)]

    assert [r.allowed for r in results] == [True, True, False]
    assert results[-1].used == 2
    assert results[-1].remaining == 0


def test_refund_returns_a_slot() -> None:
    store = InMemoryQuotaStore()
    store.consume("u1", 1, "2026-11")

    store.refund("u1", "2026-11")

    assert store.used("u1", "2026-11") == 0
    assert store.consume("u1", 1, "2026-11").allowed is True


def test_refund_never_goes_below_zero() -> None:
    store = InMemoryQuotaStore()

    store.refund("u1", "2026-11")

    assert store.used("u1", "2026-11") == 0


def test_users_and_periods_are_independent() -> None:
    store = InMemoryQuotaStore()
    store.consume("u1", 1, "2026-11")

    assert store.consume("u1", 1, "2026-11").allowed is False
    # A new month is a fresh allowance.
    assert store.consume("u1", 1, "2026-12").allowed is True
    # Another user is unaffected.
    assert store.consume("u2", 1, "2026-11").allowed is True


def test_reports_the_reset_time_as_iso_utc() -> None:
    store = InMemoryQuotaStore(clock=lambda: datetime(2026, 11, 28, tzinfo=timezone.utc))

    status = store.consume("u1", 5, "2026-11")

    assert status.resets_at.startswith("2026-12-01T00:00:00")


# ---------------------------------------------------------------------------
# SQLite store
# ---------------------------------------------------------------------------


@pytest.fixture
def db_path(tmp_path) -> str:
    return str(tmp_path / "quota.db")


def test_sqlite_allows_up_to_the_limit_then_refuses(db_path: str) -> None:
    store = SqliteQuotaStore(db_path)

    results = [store.consume("u1", 2, "2026-11") for _ in range(3)]

    assert [r.allowed for r in results] == [True, True, False]


def test_sqlite_quota_survives_a_new_store_instance(db_path: str) -> None:
    """A restart must not hand everyone a fresh allowance."""
    first = SqliteQuotaStore(db_path)
    first.consume("u1", 1, "2026-11")

    reopened = SqliteQuotaStore(db_path)

    assert reopened.used("u1", "2026-11") == 1
    assert reopened.consume("u1", 1, "2026-11").allowed is False


def test_sqlite_refund_works_and_is_clamped(db_path: str) -> None:
    store = SqliteQuotaStore(db_path)
    store.consume("u1", 1, "2026-11")

    store.refund("u1", "2026-11")
    store.refund("u1", "2026-11")  # extra refund must not go negative

    assert store.used("u1", "2026-11") == 0


def test_sqlite_is_shared_between_instances_over_the_same_file(db_path: str) -> None:
    """Two workers on one file must see one counter, not two."""
    worker_a = SqliteQuotaStore(db_path)
    worker_b = SqliteQuotaStore(db_path)

    assert worker_a.consume("u1", 2, "2026-11").allowed is True
    assert worker_b.consume("u1", 2, "2026-11").allowed is True
    # The third request is refused regardless of which worker sees it.
    assert worker_a.consume("u1", 2, "2026-11").allowed is False
    assert worker_b.used("u1", "2026-11") == 2


def test_sqlite_concurrent_callers_cannot_share_the_last_slot(db_path: str) -> None:
    """The whole point of BEGIN IMMEDIATE: exactly one winner."""
    import threading

    store = SqliteQuotaStore(db_path)
    winners: list[bool] = []
    lock = threading.Lock()

    def attempt() -> None:
        result = store.consume("u1", 1, "2026-11")
        with lock:
            winners.append(result.allowed)

    threads = [threading.Thread(target=attempt) for _ in range(8)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()

    assert winners.count(True) == 1
    assert winners.count(False) == 7


def test_sqlite_stores_only_the_counter(db_path: str) -> None:
    """Guard against a future edit that starts recording user data."""
    import sqlite3

    store = SqliteQuotaStore(db_path)
    store.consume("u1", 5, "2026-11")

    with sqlite3.connect(db_path) as connection:
        columns = [
            row[1] for row in connection.execute("PRAGMA table_info(quota)").fetchall()
        ]

    assert columns == ["period", "uid", "used"]


# ---------------------------------------------------------------------------
# Factory
# ---------------------------------------------------------------------------


def test_factory_builds_each_backend(db_path: str) -> None:
    assert isinstance(build_quota_store("memory", db_path), InMemoryQuotaStore)
    assert isinstance(build_quota_store("sqlite", db_path), SqliteQuotaStore)


def test_factory_rejects_an_unknown_backend(db_path: str) -> None:
    with pytest.raises(ValueError):
        build_quota_store("redis", db_path)


# ---------------------------------------------------------------------------
# Global service-wide cap
# ---------------------------------------------------------------------------


def test_global_cap_refuses_everyone_once_the_service_total_is_spent() -> None:
    store = InMemoryQuotaStore()
    # Two users, generous personal allowances, but only two slots service-wide.
    assert store.consume("u1", 100, "2026-11", global_limit=2).allowed is True
    assert store.consume("u2", 100, "2026-11", global_limit=2).allowed is True

    blocked = store.consume("u3", 100, "2026-11", global_limit=2)

    assert blocked.allowed is False
    assert store.total_used("2026-11") == 2


def test_a_global_refusal_consumes_neither_counter() -> None:
    store = InMemoryQuotaStore()
    store.consume("u1", 5, "2026-11", global_limit=1)

    refused = store.consume("u1", 5, "2026-11", global_limit=1)

    assert refused.allowed is False
    # The rejected request must not have advanced either counter.
    assert store.used("u1", "2026-11") == 1
    assert store.total_used("2026-11") == 1


def test_a_per_user_refusal_does_not_advance_the_global_counter() -> None:
    store = InMemoryQuotaStore()
    assert store.consume("u1", 1, "2026-11", global_limit=10).allowed is True

    refused = store.consume("u1", 1, "2026-11", global_limit=10)

    assert refused.allowed is False
    assert store.total_used("2026-11") == 1


def test_zero_global_limit_means_no_global_cap() -> None:
    store = InMemoryQuotaStore()
    for index in range(5):
        assert store.consume(f"u{index}", 100, "2026-11", global_limit=0).allowed is True


def test_refund_returns_both_the_user_and_global_slots() -> None:
    store = InMemoryQuotaStore()
    store.consume("u1", 5, "2026-11", global_limit=1)

    store.refund("u1", "2026-11")

    assert store.used("u1", "2026-11") == 0
    assert store.total_used("2026-11") == 0
    assert store.consume("u2", 5, "2026-11", global_limit=1).allowed is True


def test_sqlite_global_cap_is_shared_and_atomic(db_path: str) -> None:
    first = SqliteQuotaStore(db_path)
    second = SqliteQuotaStore(db_path)

    assert first.consume("u1", 100, "2026-11", global_limit=2).allowed is True
    assert second.consume("u2", 100, "2026-11", global_limit=2).allowed is True
    # Seen from either instance, the service total is the same.
    assert second.total_used("2026-11") == 2
    assert first.consume("u3", 100, "2026-11", global_limit=2).allowed is False


def test_sqlite_global_refusal_consumes_nothing(db_path: str) -> None:
    store = SqliteQuotaStore(db_path)
    store.consume("u1", 5, "2026-11", global_limit=1)

    assert store.consume("u1", 5, "2026-11", global_limit=1).allowed is False
    assert store.used("u1", "2026-11") == 1
    assert store.total_used("2026-11") == 1
