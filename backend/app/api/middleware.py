"""Request body size limit.

A prompt is capped at ``MAX_INPUT_CHARS`` (4000 by default), but the raw HTTP body
is not: without a ceiling an anonymous client can post hundreds of megabytes, and the
server will buffer and parse all of it before any validation runs.

This is deliberately a middleware rather than a FastAPI dependency. A dependency runs
while FastAPI is already solving the request, which means the JSON body has been read
and parsed first — too late to protect anything. Doing it here, at the ASGI layer,
rejects the request before routing, before body parsing, and before authentication
does any work.

Only ``Content-Length`` is inspected, so no body bytes are read to make the decision.
A chunked request without that header is not covered here; it still hits the
per-prompt limit further down.
"""

from __future__ import annotations

import logging
from collections.abc import Awaitable, Callable
from typing import Any

logger = logging.getLogger(__name__)

Scope = dict[str, Any]
Message = dict[str, Any]
Receive = Callable[[], Awaitable[Message]]
Send = Callable[[Message], Awaitable[None]]


class BodySizeLimitMiddleware:
    """Reject an oversized request body with a ``413`` before it is read."""

    def __init__(
        self,
        app: Any,
        max_bytes: int,
        paths: tuple[str, ...] = ("/v1/optimize",),
    ) -> None:
        self.app = app
        self.max_bytes = max_bytes
        self.paths = paths

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http" or scope.get("path") not in self.paths:
            await self.app(scope, receive, send)
            return

        raw_length = _header(scope, b"content-length")
        if raw_length is not None:
            try:
                length = int(raw_length)
            except ValueError:
                length = None

            if length is not None and length > self.max_bytes:
                # Metadata only: the body was never read, so it cannot be logged.
                logger.warning(
                    "Rejected oversized request body: path=%s bytes=%d limit=%d",
                    scope.get("path"),
                    length,
                    self.max_bytes,
                )
                response = _json_response(
                    413,
                    {
                        "error": {
                            "code": "payload_too_large",
                            "message": (
                                f"Request body exceeds the {self.max_bytes} byte limit."
                            ),
                        }
                    },
                )
                await response(scope, receive, send)
                return

        await self.app(scope, receive, send)


def _header(scope: Scope, name: bytes) -> str | None:
    for key, value in scope.get("headers", []):
        if key.lower() == name:
            return value.decode("latin-1")
    return None


def _json_response(status_code: int, payload: dict[str, Any], headers: dict[str, str] | None = None) -> Any:
    """Build a minimal ASGI response without depending on the app instance."""
    import json

    body = json.dumps(payload).encode("utf-8")

    async def respond(scope: Scope, receive: Receive, send: Send) -> None:
        await send(
            {
                "type": "http.response.start",
                "status": status_code,
                "headers": [
                    (b"content-type", b"application/json"),
                    (b"content-length", str(len(body)).encode("ascii")),
                    *[
                        (name.lower().encode("latin-1"), value.encode("latin-1"))
                        for name, value in (headers or {}).items()
                    ],
                ],
            }
        )
        await send({"type": "http.response.body", "body": body})

    return respond


class IpRateLimitMiddleware:
    """Reject a flood of requests from one address before routing or authentication.

    This is the cheap outer guard, not the accurate one. Its job is to stop an
    unauthenticated client from making authentication do work on every request. The
    per-user limit in the route is what actually protects the paid provider call.

    ``OPTIONS`` is not special-cased here on purpose: CORS wraps this middleware and
    answers every preflight itself, so a preflight never reaches this code. No
    request that arrives here is a preflight, and a guard for one would be dead code
    that looked live. A test asserts the user-visible half of that — preflights do not
    consume the budget.
    """

    def __init__(
        self,
        app: Any,
        limiter: Any,
        paths: tuple[str, ...] = ("/v1/optimize",),
    ) -> None:
        self.app = app
        self.limiter = limiter
        self.paths = paths

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http" or scope.get("path") not in self.paths:
            await self.app(scope, receive, send)
            return

        decision = self.limiter.check(_client_key(scope))
        if decision.allowed:
            await self.app(scope, receive, send)
            return

        logger.warning(
            "Rate limited by address: path=%s limit=%d window=%ss",
            scope.get("path"),
            decision.limit,
            self.limiter.window_seconds,
        )
        response = _json_response(
            429,
            {
                "error": {
                    "code": "rate_limited",
                    "message": "Too many requests. Try again shortly.",
                }
            },
            headers={"Retry-After": str(decision.retry_after)},
        )
        await response(scope, receive, send)


def _client_key(scope: Scope) -> str:
    """The caller's address, or a constant when the server cannot see one.

    Falling back to a shared key is deliberate: it can only make the limit stricter
    for everyone, never looser.
    """
    client = scope.get("client")
    if client and client[0]:
        return f"ip:{client[0]}"
    return "ip:unknown"
