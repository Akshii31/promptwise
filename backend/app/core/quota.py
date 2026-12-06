"""Per-user monthly request quota.

A rate limit answers "how fast?"; a quota answers "how much this month?". Both
matter for cost control: the rate limit stops a burst, the quota stops a slow
drip from becoming a large bill.

Design decisions worth knowing:

* **What is stored.** A row of ``(period, uid, used)`` and nothing else. No prompt
  text, no token, no email. The uid is the server-verified Firebase uid.
* **Reserve, then refund.** A request consumes its slot *before* the provider is
  called, so concurrent requests cannot all slip past the last free slot. If the
  provider then fails, the slot is refunded — the user is not charged for a
  rewrite they never received.
* **Periods are UTC calendar months.** ``2026-11`` is a period. The reset time is
  the first instant of the next month, in UTC, so it does not drift with a
  server's local timezone.

Two backends:

* :class:`InMemoryQuotaStore` — the default. Process-local and lost on restart,
  which is fine for development and **not** a real monthly cap. ``main.py`` logs a
  warning if production is configured with it.
* :class:`SqliteQuotaStore` — survives restarts and is shared by every process
  using the same file. This is the one a real deployment should set.
"""

from __future__ import annotations

import sqlite3
import threading
import time
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Callable, Dict, Protocol, Tuple

#: Reserved row key for the service-wide counter. A Firebase uid is never this string,
#: and using a single row keeps the per-user and global checks in one transaction.
_GLOBAL_KEY = "*global*"


@dataclass(frozen=True, slots=True)
class QuotaStatus:
    """The state of one caller's quota after a consume attempt."""

    allowed: bool
    used: int
    limit: int
    #: ISO-8601 UTC timestamp when the current period ends.
    resets_at: str

    @property
    def remaining(self) -> int:
        return max(0, self.limit - self.used)


def current_period(now: datetime | None = None) -> str:
    """The UTC calendar month containing ``now``, as ``YYYY-MM``."""
    moment = now or datetime.now(timezone.utc)
    return f"{moment.year:04d}-{moment.month:02d}"


def next_period_start(now: datetime | None = None) -> datetime:
    """The first instant of the following UTC month.

    Computed by month arithmetic rather than by adding 30 days, so February and
    leap years land on the right boundary.
    """
    moment = now or datetime.now(timezone.utc)
    year, month = moment.year, moment.month
    if month == 12:
        return datetime(year + 1, 1, 1, tzinfo=timezone.utc)
    return datetime(year, month + 1, 1, tzinfo=timezone.utc)


class QuotaStore(Protocol):
    """Minimal surface the route needs. Implementations must be thread-safe."""

    def consume(
        self,
        uid: str,
        limit: int,
        period: str,
        global_limit: int = 0,
    ) -> QuotaStatus:
        """Reserve one slot for ``uid``, or report that the quota is exhausted.

        ``global_limit`` is a service-wide ceiling across every user for the period.
        Zero means no global cap. Both ceilings are checked in the same atomic step,
        so a user can never take a slot the service has already spent.
        """
        ...

    def refund(self, uid: str, period: str) -> None:
        """Return a reserved slot after the work could not be delivered."""
        ...

    def used(self, uid: str, period: str) -> int:
        """Current usage, for tests and diagnostics."""
        ...

    def total_used(self, period: str) -> int:
        """Service-wide usage for the period, for tests and diagnostics."""
        ...


class InMemoryQuotaStore:
    """Process-local quota. Lost on restart; not shared between workers."""

    def __init__(self, clock: Callable[[], datetime] | None = None) -> None:
        self._clock = clock or (lambda: datetime.now(timezone.utc))
        self._counts: Dict[Tuple[str, str], int] = {}
        self._lock = threading.Lock()

    def consume(
        self,
        uid: str,
        limit: int,
        period: str,
        global_limit: int = 0,
    ) -> QuotaStatus:
        key = (period, uid)
        global_key = (period, _GLOBAL_KEY)
        resets_at = next_period_start(self._clock()).isoformat()

        with self._lock:
            used = self._counts.get(key, 0)
            total = self._counts.get(global_key, 0)

            # The global ceiling is checked first: when the service as a whole is out,
            # nobody gets a slot, whatever their personal allowance says.
            if global_limit > 0 and total >= global_limit:
                return QuotaStatus(
                    allowed=False, used=used, limit=limit, resets_at=resets_at
                )
            if used >= limit:
                return QuotaStatus(
                    allowed=False, used=used, limit=limit, resets_at=resets_at
                )

            used += 1
            self._counts[key] = used
            self._counts[global_key] = total + 1

        return QuotaStatus(allowed=True, used=used, limit=limit, resets_at=resets_at)

    def refund(self, uid: str, period: str) -> None:
        key = (period, uid)
        global_key = (period, _GLOBAL_KEY)
        with self._lock:
            used = self._counts.get(key, 0)
            if used > 0:
                self._counts[key] = used - 1
            total = self._counts.get(global_key, 0)
            if total > 0:
                self._counts[global_key] = total - 1

    def used(self, uid: str, period: str) -> int:
        with self._lock:
            return self._counts.get((period, uid), 0)

    def total_used(self, period: str) -> int:
        with self._lock:
            return self._counts.get((period, _GLOBAL_KEY), 0)


_SCHEMA = """
CREATE TABLE IF NOT EXISTS quota (
    period TEXT NOT NULL,
    uid    TEXT NOT NULL,
    used   INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (period, uid)
);
"""


class SqliteQuotaStore:
    """Quota stored in a local SQLite file, shared by every process using it.

    The consume path runs inside ``BEGIN IMMEDIATE``, which takes the write lock
    for the whole read-check-increment sequence. Two workers racing for the last
    slot therefore serialise, and exactly one gets it.
    """

    def __init__(
        self,
        path: str | Path,
        clock: Callable[[], datetime] | None = None,
        timeout: float = 5.0,
    ) -> None:
        self._path = str(path)
        self._clock = clock or (lambda: datetime.now(timezone.utc))
        self._timeout = timeout
        self._lock = threading.Lock()
        Path(self._path).parent.mkdir(parents=True, exist_ok=True)
        with self._connect() as connection:
            connection.executescript(_SCHEMA)

    def _connect(self) -> sqlite3.Connection:
        connection = sqlite3.connect(self._path, timeout=self._timeout, isolation_level=None)
        connection.execute("PRAGMA journal_mode=WAL")
        connection.execute("PRAGMA busy_timeout=%d" % int(self._timeout * 1000))
        return connection

    def consume(
        self,
        uid: str,
        limit: int,
        period: str,
        global_limit: int = 0,
    ) -> QuotaStatus:
        resets_at = next_period_start(self._clock()).isoformat()

        # The lock also keeps a single process from contending with itself, which
        # would otherwise burn the busy timeout under load.
        with self._lock, self._connect() as connection:
            connection.execute("BEGIN IMMEDIATE")
            try:
                # Both counters are read, checked and incremented inside this one
                # transaction. A rejection therefore commits nothing, so a refused
                # request consumes neither the user's allowance nor the global one.
                for key in (uid, _GLOBAL_KEY):
                    connection.execute(
                        "INSERT OR IGNORE INTO quota (period, uid, used) VALUES (?, ?, 0)",
                        (period, key),
                    )

                user_row = connection.execute(
                    "SELECT used FROM quota WHERE period = ? AND uid = ?",
                    (period, uid),
                ).fetchone()
                used = int(user_row[0]) if user_row else 0

                global_row = connection.execute(
                    "SELECT used FROM quota WHERE period = ? AND uid = ?",
                    (period, _GLOBAL_KEY),
                ).fetchone()
                total = int(global_row[0]) if global_row else 0

                rejected = (global_limit > 0 and total >= global_limit) or used >= limit
                if rejected:
                    connection.execute("COMMIT")
                    return QuotaStatus(
                        allowed=False, used=used, limit=limit, resets_at=resets_at
                    )

                used += 1
                connection.execute(
                    "UPDATE quota SET used = ? WHERE period = ? AND uid = ?",
                    (used, period, uid),
                )
                connection.execute(
                    "UPDATE quota SET used = ? WHERE period = ? AND uid = ?",
                    (total + 1, period, _GLOBAL_KEY),
                )
                connection.execute("COMMIT")
            except Exception:
                connection.execute("ROLLBACK")
                raise

        return QuotaStatus(allowed=True, used=used, limit=limit, resets_at=resets_at)

    def refund(self, uid: str, period: str) -> None:
        with self._lock, self._connect() as connection:
            connection.execute("BEGIN IMMEDIATE")
            try:
                # Give back both slots together, so the counts cannot drift apart.
                for key in (uid, _GLOBAL_KEY):
                    connection.execute(
                        "UPDATE quota SET used = MAX(used - 1, 0) "
                        "WHERE period = ? AND uid = ?",
                        (period, key),
                    )
                connection.execute("COMMIT")
            except Exception:
                connection.execute("ROLLBACK")
                raise

    def used(self, uid: str, period: str) -> int:
        with self._lock, self._connect() as connection:
            row = connection.execute(
                "SELECT used FROM quota WHERE period = ? AND uid = ?",
                (period, uid),
            ).fetchone()
        return int(row[0]) if row else 0

    def total_used(self, period: str) -> int:
        return self.used(_GLOBAL_KEY, period)

    def reset(self) -> None:
        """Delete every row. Tests and administrative resets only."""
        with self._lock, self._connect() as connection:
            connection.execute("DELETE FROM quota")


def build_quota_store(backend: str, path: str) -> QuotaStore | None:
    """Create the configured store, or None when quotas are disabled.

    Returning None (rather than a store that always allows) lets the dependency
    skip its work entirely and keeps "disabled" distinguishable from "unlimited".
    """
    if backend == "sqlite":
        return SqliteQuotaStore(path)
    if backend == "memory":
        return InMemoryQuotaStore()
    raise ValueError(f"Unknown quota backend '{backend}'. Expected 'memory' or 'sqlite'.")
