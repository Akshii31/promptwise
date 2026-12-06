"""Optimization service.

Turns a user's prompt into a tighter, clearer version through the configured
OpenAI provider. Everything here is in-memory: the original prompt, the
optimized prompt, and the full provider request and response bodies are never
stored and never logged in full.

The provider is asked for a strict JSON object so the result is validated
rather than guessed from free text. A missing, empty, or unparseable response
is a failure; this module never synthesizes a result.
"""

from __future__ import annotations

import json
import logging
import re
import time
from typing import Any

from fastapi import HTTPException, status

from app.core.config import Settings, get_settings
from app.schemas.optimize import OptimizationRequest, OptimizationResult
from app.services.protection import find_lost_content
from app.services.tokens import compute_savings, count_tokens

logger = logging.getLogger(__name__)

VALID_TARGET_MODELS = ("chatgpt", "claude", "gemini", "generic")
VALID_MODES = ("clarify", "concise", "structured")

MODE_INSTRUCTIONS: dict[str, str] = {
    "clarify": (
        "Remove ambiguity and make the request unambiguous. Keep the user's intent, "
        "tone, and every constraint intact."
    ),
    "concise": (
        "Remove filler, repeated instructions, and redundant wording. Keep the user's "
        "intent, and keep every constraint, number, and format requirement intact. "
        "If the prompt is already efficient, change as little as possible."
    ),
    "structured": (
        "Organize the prompt into clear labelled sections (for example Task, Context, "
        "Constraints, Output format). Keep every constraint intact."
    ),
}

SYSTEM_INSTRUCTION = (
    "You tighten and clarify prompts without changing what the user wants. "
    "Preserve units, numbers, URLs, endpoints, variable names, code, JSON, "
    "placeholders, safety requirements, and required output formats exactly as given. "
    "Never drop or weaken MUST, NEVER, ONLY, EXACTLY, or UNLESS. "
    "A shorter prompt that loses a requirement is a failure: when a change would drop "
    "meaning, keep the original wording instead. "
    "Return only the requested JSON object."
)

# JSON Schema for the provider's structured output. Strict mode requires every key
# to be listed in `required` and `additionalProperties: false`.
RESULT_SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {
        "optimizedPrompt": {
            "type": "string",
            "description": "The rewritten prompt. Never empty.",
        },
        "changes": {
            "type": "array",
            "items": {"type": "string"},
            "description": "One short sentence per change made.",
        },
        "preservedRequirements": {
            "type": "array",
            "items": {"type": "string"},
            "description": "Requirements, numbers, or formats confirmed intact.",
        },
        "warnings": {
            "type": "array",
            "items": {"type": "string"},
            "description": "Anything the caller should double-check.",
        },
    },
    "required": ["optimizedPrompt", "changes", "preservedRequirements", "warnings"],
    "additionalProperties": False,
}

_CONTROL_CHARS = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")


class OptimizationServiceError(HTTPException):
    """Base class for failures the route turns into an error envelope."""

    def __init__(self, message: str, status_code: int = status.HTTP_502_BAD_GATEWAY) -> None:
        super().__init__(status_code=status_code, detail=message)


class OptimizationUnavailableError(OptimizationServiceError):
    """The provider or integration is unavailable, or returned unusable output."""

    def __init__(self, message: str) -> None:
        super().__init__(message, status_code=status.HTTP_503_SERVICE_UNAVAILABLE)


class OptimizationValidationError(OptimizationServiceError):
    """The request is invalid (blank prompt, unsupported model or mode, too long)."""

    def __init__(self, message: str) -> None:
        super().__init__(message, status_code=status.HTTP_422_UNPROCESSABLE_CONTENT)


def _strip_control_chars(text: str) -> str:
    """Drop characters that should never survive a copy/paste round trip."""
    if not text:
        return text
    return _CONTROL_CHARS.sub("", text)


def _provider_status(exc: BaseException) -> str:
    """Best-effort HTTP status from a provider exception, safe to log.

    Reads only numeric attributes. The exception *message* is deliberately never
    touched, because SDK errors can quote the request body and therefore the prompt.
    """
    for attribute in ("status_code", "status", "http_status"):
        value = getattr(exc, attribute, None)
        if isinstance(value, int) and not isinstance(value, bool):
            return str(value)
    return "unknown"


def _dedupe(items: Any, limit: int) -> list[str]:
    """Coerce a provider list to trimmed, non-empty, de-duplicated strings."""
    if not isinstance(items, list):
        return []
    seen: set[str] = set()
    cleaned: list[str] = []
    for item in items:
        if not isinstance(item, str):
            continue
        value = item.strip()
        if not value or value in seen:
            continue
        seen.add(value)
        cleaned.append(value)
        if len(cleaned) >= limit:
            break
    return cleaned


class _OpenAIService:
    """Thin client over the official OpenAI Python SDK Responses API."""

    def __init__(self, config: Settings) -> None:
        self._config = config
        self._client: Any = None

    @property
    def client(self) -> Any:
        if self._client is None:
            try:
                import openai  # imported lazily so the app runs without a key
            except Exception as exc:  # pragma: no cover - dependency error
                raise OptimizationUnavailableError(
                    "The OpenAI integration is unavailable."
                ) from exc

            if not self._config.openai_api_key:
                raise OptimizationUnavailableError(
                    "The OpenAI provider is not configured."
                )
            self._client = openai.OpenAI(
                api_key=self._config.openai_api_key,
                timeout=float(self._config.openai_timeout_seconds),
            )
        return self._client

    def _create_response(self, payload: dict[str, Any]) -> Any:
        """Single seam for the network call; tests patch this instead of the SDK."""
        return self.client.responses.create(**payload)

    def optimize(self, request: OptimizationRequest, *, correction: str | None = None) -> dict[str, Any]:
        """Call the provider and return the parsed JSON object.

        Args:
            request: the validated request.
            correction: an optional extra instruction for a single retry. It is built
                from fixed category labels only, never from prompt text.

        Raises:
            OptimizationUnavailableError: transport failure, empty output, or
                output that is not a JSON object.
        """
        config = self._config
        payload = {
            "model": config.openai_model,
            "instructions": SYSTEM_INSTRUCTION,
            "input": self._build_input(request, correction),
            "store": False,
            # Hard ceiling on billed output. Without this a runaway generation is
            # paid for in full and only truncated afterwards.
            "max_output_tokens": config.openai_max_output_tokens,
            "text": {
                "format": {
                    "type": "json_schema",
                    "name": "prompt_optimization",
                    "strict": True,
                    "schema": RESULT_SCHEMA,
                }
            },
        }

        started = time.monotonic()
        # Metadata only: model, mode, and lengths. Never the prompt text.
        logger.info(
            "Optimization request started: model=%s mode=%s target=%s input_chars=%d",
            config.openai_model,
            request.mode,
            request.targetModel,
            len(request.prompt),
        )

        try:
            response = self._create_response(payload)
        except OptimizationUnavailableError:
            raise
        except Exception as exc:
            # Never log str(exc): provider SDK errors can embed the request body, which
            # contains the user's prompt. The exception type and HTTP status are enough
            # to diagnose a failure, and neither can carry prompt text.
            logger.error(
                "Optimization request failed after %.2fs: type=%s status=%s",
                time.monotonic() - started,
                type(exc).__name__,
                _provider_status(exc),
            )
            raise OptimizationUnavailableError("The OpenAI provider is unavailable.") from exc

        logger.info(
            "Optimization request completed: model=%s latency=%.2fs",
            config.openai_model,
            time.monotonic() - started,
        )

        raw_text = getattr(response, "output_text", None)
        if not isinstance(raw_text, str) or not raw_text.strip():
            raise OptimizationUnavailableError("The OpenAI provider returned no content.")

        try:
            parsed = json.loads(raw_text)
        except json.JSONDecodeError as exc:
            logger.error("Provider returned non-JSON output.")
            raise OptimizationUnavailableError(
                "The OpenAI provider returned an unreadable response."
            ) from exc

        if not isinstance(parsed, dict):
            raise OptimizationUnavailableError(
                "The OpenAI provider returned an unreadable response."
            )
        return parsed

    def _build_input(
        self, request: OptimizationRequest, correction: str | None = None
    ) -> list[dict[str, str]]:
        target = (
            "any large language model"
            if request.targetModel == "generic"
            else f"{request.targetModel}"
        )
        correction_line = (
            f"Your previous attempt dropped: {correction}. "
            "Rewrite again and keep all of them exactly as given.\n"
            if correction
            else ""
        )
        return [
            {
                "role": "user",
                "content": (
                    f"Target model: {target}.\n"
                    f"Mode: {request.mode}. {MODE_INSTRUCTIONS[request.mode]}\n"
                    f"{correction_line}\n"
                    "Prompt to optimize:\n"
                    "<<<PROMPT\n"
                    f"{request.prompt}\n"
                    "PROMPT>>>"
                ),
            }
        ]


class OptimizationService:
    """Public service surface: validates input, calls the provider, shapes the result."""

    def __init__(self, config: Settings | None = None) -> None:
        self._config = config or get_settings()

    def optimize(self, request: OptimizationRequest) -> OptimizationResult:
        if not request.prompt.strip():
            raise OptimizationValidationError("prompt must not be blank.")
        if len(request.prompt) > self._config.max_input_chars:
            raise OptimizationValidationError(
                f"prompt exceeds the {self._config.max_input_chars} character limit."
            )
        if request.targetModel not in VALID_TARGET_MODELS:
            raise OptimizationValidationError("targetModel is not supported.")
        if request.mode not in VALID_MODES:
            raise OptimizationValidationError("mode is not supported.")

        provider = _OpenAIService(self._config)

        # First attempt.
        raw = provider.optimize(request)
        lost = self._lost_details(raw, request.prompt)
        if lost:
            # One retry, with the missing categories named. The instruction is built
            # from fixed labels, so no prompt text is sent back to the provider.
            logger.info("Rewrite dropped protected detail; retrying once.")
            raw = provider.optimize(request, correction=", ".join(dict.fromkeys(lost)))
            lost = self._lost_details(raw, request.prompt)

        if lost:
            # Still unsafe. Return the user's own prompt, byte for byte, rather than a
            # shorter rewrite that silently drops a requirement.
            logger.info("Rewrite still unsafe after retry; returning the original prompt.")
            return self._fallback_result(request, lost)

        result = self._shape(raw, request)

        logger.info(
            "Optimization completed: mode=%s target=%s input_chars=%d output_chars=%d "
            "tokens_in=%s tokens_out=%s saved=%s method=%s changes=%d warnings=%d",
            request.mode,
            request.targetModel,
            len(request.prompt),
            len(result.optimizedPrompt),
            result.originalTokenCount,
            result.optimizedTokenCount,
            result.tokensSaved,
            result.tokenCountMethod,
            len(result.changeSummary),
            len(result.validationIssues),
        )
        return result

    def _lost_details(self, raw: dict[str, Any], original: str) -> list[str]:
        """Protected detail the candidate prompt dropped.

        A missing or non-string ``optimizedPrompt`` returns an empty list here: that is
        a provider failure, which ``_shape`` reports as unavailable rather than a
        fallback. Only a real rewrite that lost detail triggers the retry path.
        """
        candidate = raw.get("optimizedPrompt")
        if not isinstance(candidate, str) or not candidate.strip():
            return []
        return find_lost_content(original, _strip_control_chars(candidate.strip()))

    def _fallback_result(self, request: OptimizationRequest, lost: list[str]) -> OptimizationResult:
        """The exact original prompt, marked as a fallback.

        The text is the user's own, untouched. Token fields are null rather than
        guessed, and ``tokensSaved`` is honestly zero: nothing was rewritten, so
        nothing was saved. ``lost`` is a list of fixed categories, safe to return.
        """
        return OptimizationResult(
            optimizedPrompt=request.prompt,
            originalTokenCount=None,
            optimizedTokenCount=None,
            tokensSaved=0,
            reductionPercent=0.0,
            tokenCountMethod=None,
            validationStatus="warnings",
            validationIssues=[
                "The rewrite would have dropped protected detail, so your original "
                "prompt is shown unchanged. Nothing was saved."
            ],
            changeSummary=[],
            preservedRequirements=[],
            fallbackUsed=True,
        )

    def _shape(self, raw: dict[str, Any], request: OptimizationRequest) -> OptimizationResult:
        optimized = raw.get("optimizedPrompt")
        if not isinstance(optimized, str) or not optimized.strip():
            raise OptimizationUnavailableError("The OpenAI provider returned no optimized prompt.")

        cleaned = _strip_control_chars(optimized.strip())
        warnings = _dedupe(raw.get("warnings"), limit=10)
        validation_issues = list(warnings)

        too_long = len(cleaned) > self._config.max_output_chars
        if too_long:
            validation_issues.append(
                "The optimized prompt exceeded the output limit and was shortened."
            )

        # Count against the text that actually ships, so the number the user sees
        # matches the prompt they will paste.
        shipped = cleaned[: self._config.max_output_chars]
        original_count = count_tokens(request.prompt, request.targetModel)
        optimized_count = count_tokens(shipped, request.targetModel)
        metrics = compute_savings(original_count, optimized_count)

        return OptimizationResult(
            optimizedPrompt=shipped,
            originalTokenCount=metrics["originalTokenCount"],  # type: ignore[arg-type]
            optimizedTokenCount=metrics["optimizedTokenCount"],  # type: ignore[arg-type]
            tokensSaved=metrics["tokensSaved"],  # type: ignore[arg-type]
            reductionPercent=metrics["reductionPercent"],  # type: ignore[arg-type]
            tokenCountMethod=metrics["tokenCountMethod"],  # type: ignore[arg-type]
            validationStatus="warnings" if validation_issues else "passed",
            validationIssues=validation_issues,
            changeSummary=_dedupe(raw.get("changes"), limit=10),
            preservedRequirements=_dedupe(raw.get("preservedRequirements"), limit=20),
            fallbackUsed=False,
        )


def build_optimization_service(settings: Settings | None = None) -> OptimizationService:
    """Build the service from settings. Accepts an explicit instance for dependency overrides."""
    return OptimizationService(settings)
