"""Pydantic models for the authentication endpoints."""

from __future__ import annotations

from pydantic import BaseModel, ConfigDict, Field


class AuthMeResponse(BaseModel):
    """Identity payload returned by ``GET /v1/auth/me``."""

    model_config = ConfigDict(frozen=True)

    authenticated: bool = Field(description="Whether a valid Firebase ID token was presented.")
    uid: str = Field(description="Server-verified uid from the Firebase ID token.")
