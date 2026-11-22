"""Request/response models for the authentication API."""

from __future__ import annotations

from pydantic import BaseModel, Field


class AuthMeResponse(BaseModel):
    """PromptWise identity response for ``GET /v1/auth/me``.

    Safe by construction: the response never contains profile details or display
    names, and the only data a client receives is the verified user ID and the
    authenticated flag.
    """

    authenticated: bool = Field(default=True, description="Always true when this endpoint answers.")
    uid: str = Field(min_length=1, description="User ID verified from the Firebase ID token.")
