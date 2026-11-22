"""Logging setup for the PromptWise API.

The format intentionally carries no request bodies or prompt content. Callers must
never pass prompt text to a logger.
"""

from __future__ import annotations

import logging

LOG_FORMAT = "%(asctime)s | %(levelname)s | %(name)s | %(message)s"
LOG_DATE_FORMAT = "%Y-%m-%d %H:%M:%S"


def configure_logging(level: str = "INFO") -> None:
    """Configure root logging once, using an explicit level."""

    resolved_level = getattr(logging, level.upper(), logging.INFO)
    logging.basicConfig(level=resolved_level, format=LOG_FORMAT, datefmt=LOG_DATE_FORMAT)

    # Access logs include paths and status codes only, never bodies.
    logging.getLogger("uvicorn.access").setLevel(resolved_level)
