"""Optimization service.

Turns a user's prompt into a tighter, clearer version through the configured
OpenAI provider. Everything here is in-memory: the original prompt, the
optimized prompt, and the full request and response bodies are never stored and
are never logged in full.
"""

from __future__ import annotations

import logging
import re
import time
from typing import Any, Mapping

from fastapi import HTTPException, status

from app.core.config import Settings, get_settings

logger = logging.getLogger(__name__)

_REQUEST_BODY_KEYS_TO_REDACT = frozenset(
    {
        "prompt",
        "messages",
        "input",
        "text",
        "tool_choice",
        "stop",
        "temperature",
        "response_format",
        "metadata",
    }
)

_RESPONSE_BODY_KEYS_TO_REDACT = frozenset(
    {
        "optimized_prompt",
        "choices",
        "output",
        "content",
        "message",
        "text",
        "role",
        "usage",
        "error",
        "message_id",
    }
)


class OptimizationServiceError(HTTPException):
    def __init__(self, message: str, status_code: int = status.HTTP_502_BAD_GATEWAY) -> None:
        super().__init__(status_code=status_code, detail=message)


class OptimizationUnavailableError(OptimizationServiceError):
    def __init__(self, message: str) -> None:
        super().__init__(message, status_code=status.HTTP_503_SERVICE_UNAVAILABLE)


class OptimizationValidationError(OptimizationServiceError):
    def __init__(self, message: str) -> None:
        super().__init__(message, status_code=status.HTTP_422_UNPROCESSABLE_CONTENT)


def _redact(meta: Mapping[str, Any], *keys: str) -> str:
    """Return a short summary of the key/value pairs, excluding the values
    themselves. This is the only place prompt/request content reaches a log
    line, and it never includes the value."""
    present = {key: "present" for key in keys if key in meta}
    if not present:
        return "no known content keys present"
    return "prompt content keys present; values redacted for logging."


def _summarize_request_body(body: Mapping[str, Any]) -> str:
    """Return a redacted summary of a provider request body. No value is ever
    written to a log, stored, or echoed to a caller."""
    if not isinstance(body, Mapping):
        return "request body not a mapping"
    keys = set(body.keys())
    interesting = keys & _REQUEST_BODY_KEYS_TO_REDACT
    return _redact(body, *interesting)


def _summarize_response_body(body: Mapping[str, Any]) -> str:
    """Return a redacted summary of a provider response body. No value is ever
    written to a log, stored, or echoed to a caller."""
    if not isinstance(body, Mapping):
        return "response body not a mapping"
    keys = set(body.keys())
    interesting = keys & _RESPONSE_BODY_KEYS_TO_REDACT
    return _redact(body, *interesting)


def _redact_html(text: str) -> str:
    """Remove control characters that indicate a payload was copied into a
    developer log by mistake."""
    if not text:
        return text
    return re.sub(r"[\x00-\x1f\x7f]", "", text)


class _OpenAIService:
    """Thin client over the official OpenAI Python SDK Responses API."""

    def __init__(self, config: Settings) -> None:
        self._config = config
        self._client = None

    @property
    def client(self):
        if self._client is None:
            try:
                import openai  # type: ignore

                self._client = openai.OpenAI(api_key=self._config.openai_api_key)
            except Exception as exc:
                raise OptimizationUnavailableError(
                    "The OpenAI integration is unavailable."
                ) from exc
        return self._client

    def optimize(self, prompt: str, target_model: str, mode: str) -> dict[str, Any]:
        config = self._config
        if len(prompt) > config.max_input_chars:
            raise OptimizationValidationError(
                f"prompt exceeds the {config.max_input_chars} character limit."
            )

        request_body: dict[str, Any] = {
            "model": config.openai_model,
            "instructions": mode,
            "input": self._build_messages(prompt, target_model, mode),
        }

        start = time.monotonic()
        summary = _summarize_request_body(request_body)
        logger.info(
            "Optimization request started: model=%s mode=%s len=%d %s",
            config.openai_model,
            mode,
            len(prompt),
            summary,
        )

        try:
            response = self.client.responses.create(
                store=False,
                extra_body=request_body,
                timeout=config.openai_timeout_seconds,
            )
        except Exception as exc:
            logger.error(
                "Optimization request failed after %.2fs: %s",
                time.monotonic() - start,
                exc,
            )
            raise OptimizationUnavailableError("The OpenAI provider is unavailable.") from exc

        summary = _summarize_response_body(getattr(response, "invalid_response", None) or {})
        logger.info(
            "Optimization request completed: model=%s latency=%.2fs %s",
            config.openai_model,
            time.monotonic() - start,
            summary,
        )

        result = self._extract_result(response)
        if not result or not str(result).strip():
            raise OptimizationUnavailableError("The OpenAI provider returned no content.")
        return result

    def _build_messages(self, prompt: str, target_model: str, mode: str) -> list[dict[str, Any]]:
        return [
            {"role": "system", "content": self._system_instruction(mode, target_model)},
            {"role": "user", "content": prompt},
        ]

    def _system_instruction(self, mode: str, target_model: str) -> str:
        provider = "the model you have been asked to optimize for" if target_model == "generic" else f"{target_model} model"
        return (
            "You tighten and clarify prompts without changing what the user wants. "
            "Always keep units, numbers, URLs, variables, code, JSON, constraints, "
            "and required output formats exactly as given. "
            f"Current mode: {mode}. Target provider: {provider}."
        )

    def _extract_result(self, response: Any) -> str:
        if response is None:
            return ""
        for attr in ("output_text", "output", "text", "content", "final_output"):
            value = getattr(response, attr, None)
            if value:
                return str(value)
        return ""


class OptimizationService:
    """Public service surface. A settings-only fallback replaces it in tests."""

    def __init__(self, config: Settings | None = None) -> None:
        self._config = config or get_settings()

    def optimize(self, request: dict[str, Any]) -> dict[str, Any]:
        prompt = str(request.get("prompt") or "")
        target_model = str(request.get("targetModel") or "chatgpt")
        mode = str(request.get("mode") or "clarify")

        if not prompt.strip():
            raise OptimizationValidationError("prompt must not be blank.")
        if len(prompt) > self._config.max_input_chars:
            raise OptimizationValidationError(
                f"prompt exceeds the {self._config.max_input_chars} character limit."
            )

        if target_model not in {"chatgpt", "claude", "gemini", "generic"}:
            raise OptimizationValidationError("targetModel is not supported.")
        if mode not in {"clarify", "concise", "structured"}:
            raise OptimizationValidationError("mode is not supported.")

        _open_ai_service = _OpenAIService(self._config)
        raw = _open_ai_service.optimize(prompt, target_model, mode)

        validated = self._validate(raw)
        logger.info(
            "Optimization completed: optimized_length=%d mode=%s target=%s",
            len(validated.get("optimizedPrompt", "")),
            request.get("mode"),
            request.get("targetModel"),
        )
        return validated

    def _validate(self, raw: Any) -> dict[str, Any]:
        if not isinstance(raw, dict):
            raise OptimizationUnavailableError("The OpenAI provider returned an invalid response.")
        optimized = raw.get("optimizedPrompt")
        if not isinstance(optimized, str) or not optimized.strip():
            raise OptimizationUnavailableError("The OpenAI provider returned no optimized prompt.")
        return {
            "optimizedPrompt": _redact_html(optimized.strip()[: self._config.max_optimized_chars]),
            "changes": [str(item) for item in raw.get("changes", []) if str(item).strip()],
            "preservedRequirements": [
                str(item) for item in raw.get("preservedRequirements", []) if str(item).strip()
            ],
            "warnings": [str(item) for item in raw.get("warnings", []) if str(item).strip()],
        }


def build_optimization_service() -> OptimizationService:
    return OptimizationService()
