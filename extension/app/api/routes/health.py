"""Readiness probe used by the deployment pipeline and load balancers."""

from __future__ import annotations

from fastapi import APIRouter
from pydantic import BaseModel

router = APIRouter(tags=["health"])


class HealthResponse(BaseModel):
    status: str
    application: str


@router.get("/health", response_model=HealthResponse)
def health() -> HealthResponse:
    """Always healthy; PromptWise keeps context in the client."""
    return HealthResponse(status="healthy", application="PromptWise")
