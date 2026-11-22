"""Run the API locally with host and port taken from the environment.

Usage (from ``backend/``, virtual environment active)::

    python -m app            # production-style single process
    python -m app --reload   # development reloader
"""

import sys

import uvicorn

from app.core.config import get_settings


def main() -> None:
    settings = get_settings()
    uvicorn.run(
        "app.main:app",
        host=settings.host,
        port=settings.port,
        reload="--reload" in sys.argv[1:],
        log_level=settings.log_level.lower(),
    )


if __name__ == "__main__":
    main()
