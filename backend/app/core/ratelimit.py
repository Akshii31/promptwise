"""In-memory request rate limiting.

Two limits guard the optimization endpoint:

1. **Per user**, checked after authentication. This is the one that protects the
   real cost: every allowed request can reach a paid AI provider.
2. **Per client IP**, checked at the ASGI layer before routing, so an
   unauthenticated flood is rejected without doing authentication work.

Both use the same sliding-window counter.

Deliberate limits of this implementation, stated rather than glossed over:

- State is **in memory**, so the limit is per process. ``uvicorn --workers 4``
  allows roughly four times the configured rate across the process pool, and a
  restart resets every counter. A shared store (Redis or similar) is the fix when
  that matters; nothing here pretends to be that.
- The per-IP key comes from the ASGI socket address. Behind a proxy that does not
  preserve the client address, every request shares one key, which makes the IP
  limit useless — but never unsafe, because the per-user limit still applies.
- Only the key and a timestamp list are stored. No prompt text, no token, and no
  request body is ever read or retained.
"""

from __future__ import annotations

import math
import threading
import time
from collections import deque
from dataclasses import dataclass
from typing import Callable, Deque, Dict


@dataclass(frozen=True, slots=True)
class Decision:
    """The outcome of one check, carrying everything a 429 needs to explain itself."""

    allowed: bool
    limit: int
    remaining: int
    #: Seconds until the caller may retry. Zero when the request was allowed.
    retry_after: int


class SlidingWindowLimiter:
    """Allow at most ``limit`` requests per ``window_seconds`` for a given key.

    A sliding window (rather than a fixed bucket) means a caller cannot burst twice
    the limit across a boundary, e.g. at 59s and 61s.
    """

    def __init__(
        self,
        limit: int,
        window_seconds: int,
        *,
        max_keys: int = 10_000,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        if limit < 1:
            raise ValueError("limit must be at least 1")
        if window_seconds < 1:
            raise ValueError("window_seconds must be at least 1")

        self.limit = limit
        self.window_seconds = window_seconds
        self.max_keys = max_keys
        self._clock = clock
        self._hits: Dict[str, Deque[float]] = {}
        # A limiter is itself a denial-of-service target: unbounded keys would leak
        # memory. Uvicorn may also run request handlers on a thread pool, so the
        # bookkeeping is locked.
        self._lock = threading.Lock()

    def check(self, key: str) -> Decision:
        """Record a hit for ``key`` and report whether it is allowed."""
        now = self._clock()
        cutoff = now - self.window_seconds

        with self._lock:
            hits = self._hits.get(key)
            if hits is None:
                if len(self._hits) >= self.max_keys:
                    self._evict_oldest(cutoff)
                hits = deque()
                self._hits[key] = hits

            while hits and hits[0] <= cutoff:
                hits.popleft()

            if len(hits) >= self.limit:
                oldest = hits[0]
                retry_after = max(1, math.ceil(self.window_seconds - (now - oldest)))
                return Decision(
                    allowed=False,
                    limit=self.limit,
                    remaining=0,
                    retry_after=retry_after,
                )

            hits.append(now)
            return Decision(
                allowed=True,
                limit=self.limit,
                remaining=self.limit - len(hits),
                retry_after=0,
            )

    def reset(self) -> None:
        """Forget every key. Used by tests and on explicit administrative reset."""
        with self._lock:
            self._hits.clear()

    def _evict_oldest(self, cutoff: float) -> None:
        """Drop idle keys before tracking a new one, so memory stays bounded.

        Expired keys go first. If none are expired, the least recently seen key is
        dropped, which is the safest thing to lose: it is the caller least likely
        to be mid-session.
        """
        stale = [key for key, hits in self._hits.items() if not hits or hits[-1] <= cutoff]
        for key in stale:
            del self._hits[key]
        if len(self._hits) < self.max_keys:
            return

        oldest_key = min(self._hits, key=lambda k: self._hits[k][-1] if self._hits[k] else 0.0)
        del self._hits[oldest_key]
