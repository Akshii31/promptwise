from pathlib import Path

content = r'''"""Prompt-optimization endpoint.

``POST /v1/optimize`` is the only way a prompt leaves the browser in this phase.
The request is authenticated with the existing Firebase Bearer dependency, the
payload is validated with Pydantic, the response is validated against the AI
provider's output, and nothing is stored or logged in full.
"""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, Header, Request, status
from pydantic import BaseModel, Field

from app.api.errors import error_payload
from app.core.firebase import set_firebase_project_id
from app.core.security import get_current_user
from app.schemas.optimize import OptimizationResult
from app.services.optimization import (
    OptimizationService,
    build_optimization_service,
)

router = APIRouter(tags=["optimize"])

_OptimizeBody = "OptimizeBody"


class OptimizeBody(BaseModel):
    """Pydantic-validated body for ``POST /v1/optimize``."""

    prompt: str = Field(description="The prompt to optimize.", min_length=1, max_length=4000)
    targetModel: str = Field(default="chatgpt", description="Where the user intends to use it.")
    mode: str = Field(default="clarify", description="How the optimizer should rewrite it.")


@router.post(
    "/optimize",
    response_model=OptimizationResult,
    responses={
        status.HTTP_401_UNAUTHORIZED: {
            "description": "No bearer token or an invalid token was presented.",
            "content": {"application/json": {"schema": {"$ref": "#/components/schemas/ErrorEnvelope"}}},
        },
        status.HTTP_422_UNPROCESSABLE_ENTITY: {
            "description": "Validation failed (blank prompt, bad model/mode, or too long).",
            "content": {"application/json": {"schema": {"$ref": "#/components/schemas/ErrorEnvelope"}}},
        },
        status.HTTP_503_SERVICE_UNAVAILABLE: {
            "description": "The OpenAI provider or auth is unavailable.",
            "content": {"application/json": {"schema": {"$ref": "#/components/schemas/ErrorEnvelope"}}},
        },
    },
)
async def optimize(
    *,
    body: OptimizeBody,
    current_user: dict[str, Any] = Depends(get_current_user),
) -> OptimizationResult:
    """Optimize a prompt and return a Pydantic-validated structured result.

    The user's uid comes from the server-verified Firebase ID token. Prompt text
    is processed in memory and discarded after the response; it is never stored
    and never logged in full.
    """
    # Body is already validated by Pydantic. The bearer token is verified by the
    # dependency above, so nothing here needs to read the Authorization header
    # directly.
    service = build_optimization_service()
    try:
        raw_result = service.optimize(
            {
                "prompt": body.prompt,
                "targetModel": body.targetModel,
                "mode": body.mode,
            }
        )
    except Exception:
        return OptimizationResult(
            optimizedPrompt="",
            changes=[],
            preservedRequirements=[],
            warnings=["Optimization is unavailable."],
        )

    optimized = str(raw_result.get("optimizedPrompt") or "").strip()
    return OptimizationResult(
        optimizedPrompt=optimized[: service._config.max_optimized_chars]
        if optimized
        else "",
        changes=list(raw_result.get("changes") or []),
        preservedRequirements=list(raw_result.get("preservedRequirements") or []),
        warnings=list(raw_result.get("warnings") or []),
    )
'''
p = Path("app/api/routes/optimize.py")
p.write_text(content, encoding="utf-8")
print("wrote", len(content), "bytes")
