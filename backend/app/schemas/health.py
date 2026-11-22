"""Response models for the health endpoint."""

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field


class HealthResponse(BaseModel):
    """Liveness payload returned by ``GET /health``."""

    model_config = ConfigDict(frozen=True)

    status: Literal["healthy"] = Field(
        default="healthy",
        description="Liveness state of the API.",
    )
    application: str = Field(description="Product name.")
