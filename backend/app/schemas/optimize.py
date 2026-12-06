"""Pydantic models for ``POST /v1/optimize``.

The response contract mirrors ``extension/types/optimization.ts`` exactly. Every
token metric is nullable on purpose: the UI renders ``Unavailable`` when a
number is unknown, so the service must be able to say "I don't have that
number" instead of guessing.

The token fields stay ``None`` until a token counter exists (phase 8). The
request model is the single source of the input limits; the route must not
duplicate them.
"""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

TargetModel = Literal["chatgpt", "claude", "gemini", "generic"]
OptimizationMode = Literal["clarify", "concise", "structured"]
TokenCountMethod = Literal["provider_reported", "estimated"]
ValidationStatus = Literal["passed", "warnings", "failed"]


class OptimizationRequest(BaseModel):
    """Payload accepted by ``POST /v1/optimize``."""

    model_config = ConfigDict(extra="forbid")

    prompt: str = Field(
        description="The prompt to optimize.",
        min_length=1,
    )
    targetModel: TargetModel = Field(
        default="chatgpt",
        description="Where the user intends to run the optimized prompt.",
    )
    mode: OptimizationMode = Field(
        default="clarify",
        description="How the optimizer should rewrite the prompt.",
    )

    @field_validator("prompt")
    @classmethod
    def prompt_not_blank(cls, value: str) -> str:
        """Reject blank or whitespace-only prompts and trim surrounding space."""
        trimmed = value.strip()
        if not trimmed:
            raise ValueError("prompt must not be blank.")
        return trimmed


class OptimizationResult(BaseModel):
    """Structured result returned to the extension.

    Field names match the TypeScript type one-for-one; do not rename them to
    snake_case, the extension consumes camelCase.
    """

    optimizedPrompt: str = Field(min_length=1)
    originalTokenCount: int | None = Field(
        default=None,
        description="Provider-reported or estimated tokens in the original prompt.",
    )
    optimizedTokenCount: int | None = Field(
        default=None,
        description="Provider-reported or estimated tokens in the optimized prompt.",
    )
    tokensSaved: int | None = Field(
        default=None,
        description="Original minus optimized. Negative values are reported honestly.",
    )
    reductionPercent: float | None = Field(
        default=None,
        description="((original - optimized) / original) * 100, unrounded.",
    )
    tokenCountMethod: TokenCountMethod | None = Field(
        default=None,
        description="How the token totals were produced. ``estimated`` is never presented as exact.",
    )
    validationStatus: ValidationStatus = Field(
        default="passed",
        description="Outcome of the structural preservation check.",
    )
    validationIssues: list[str] = Field(
        default_factory=list,
        description="Known gaps a caller should be told about.",
    )
    changeSummary: list[str] = Field(
        default_factory=list,
        description="Human-readable list of what the optimizer changed.",
    )
    preservedRequirements: list[str] = Field(
        default_factory=list,
        description="Instructions, facts, and formats confirmed to be intact.",
    )
    fallbackUsed: bool = Field(
        default=False,
        description=(
            "True when the exact original prompt was returned because the rewrite "
            "dropped a protected detail twice. Token fields are zero in that case."
        ),
    )

    @field_validator("optimizedPrompt")
    @classmethod
    def optimized_prompt_not_blank(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("optimizedPrompt must not be blank.")
        return value
