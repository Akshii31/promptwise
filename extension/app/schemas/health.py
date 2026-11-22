"""Pydantic schema for the health endpoint response."""

from __future__ import annotations

from pydantic import BaseModel


class HealthResponse(BaseModel):
    status: str
    application: str
