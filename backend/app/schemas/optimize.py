"""Pydantic models for the prompt-optimization endpoint."""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator


class OptimizationRequest(BaseModel):
    """Payload accepted by ``POST /v1/optimize``."""

    prompt: str = Field(description="The prompt to optimize.", min_length=1, max_length=4000)
    targetModel: Literal["chatgpt", "claude", "gemini", "generic"] = Field(
        default="chatgpt",
        description="Where the user intends to run the optimized prompt.",
    )
    mode: Literal["clarify", "concise", "structured"] = Field(
        default="clarify",
        description="How the optimizer should rewrite the prompt.",
    )

    @field_validator("prompt")
    @classmethod
    def prompt_not_blank(cls, value: str) -> str:
        trimmed = value.strip()
        if not trimmed:
            raise ValueError("prompt must not be blank.")
        return trimmed


class OptimizationChange(BaseModel):
    """One human-readable description of what the optimizer changed."""

    text: str = Field(min_length=1, max_length=500)


class OptimizationWarning(BaseModel):
    """A known limitation carried to the caller."""

    text: str = Field(min_length=1, max_length=1000)


class OptimizationResult(BaseModel):
    """Structured result validated against the AI provider's output."""

    model_config = ConfigDict(populate_by_name=True)

    optimizedPrompt: str = Field(min_length=1, max_length=40000)
    changes: list[str] = Field(default_factory=list)
    preservedRequirements: list[str] = Field(default_factory=list)
    warnings: list[str] = Field(default_factory=list)

    @field_validator("optimizedPrompt")
    @classmethod
    def optimized_prompt_not_blank(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("optimizedPrompt must not be blank.")
        return value
