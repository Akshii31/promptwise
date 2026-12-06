"""Token counting.

Honesty rules this module keeps:

- A count is only labelled ``provider_reported`` when a provider actually produced it.
- Otherwise it is labelled ``estimated``, including OpenAI tokenization done locally
  with that provider's own encoder (it is exact for the model family, but it is not a
  billable, provider-issued count for this request).
- If no provider can be reached, the fallback is a documented character heuristic,
  still labelled ``estimated``. Numbers are never invented or rounded to look better.
- Negative savings are returned as they are. A prompt that grew is reported as growth.
"""

from __future__ import annotations

import functools
import logging
from dataclasses import dataclass
from typing import Literal

from app.core.config import Settings

logger = logging.getLogger(__name__)

TokenMethod = Literal["provider_reported", "estimated"]

# OpenAI's current tokenizer family. Good for GPT-4o/4.1/5-class models; a close
# approximation for Claude and Gemini, which is why those are labelled estimated.
_OPENAI_ENCODING = "o200k_base"

# Documented fallback when no tokenizer or provider is available. Roughly 4 characters
# per token for English prose. Flagged as an estimate everywhere it is used.
_CHARS_PER_TOKEN_ESTIMATE = 4


@dataclass(frozen=True, slots=True)
class TokenCount:
    """A count plus how it was obtained."""

    tokens: int
    method: TokenMethod

    @property
    def label(self) -> str:
        return "provider-reported" if self.method == "provider_reported" else "estimated"


@functools.lru_cache(maxsize=2)
def _encoder(name: str):
    """Load a tiktoken encoder once, or return None if unavailable."""
    try:
        import tiktoken
    except Exception:  # pragma: no cover - optional dependency missing
        logger.warning("tiktoken is unavailable; token counts will be estimated.")
        return None

    try:
        return tiktoken.get_encoding(name)
    except Exception:  # pragma: no cover - tiktoken data missing
        return None


def _estimate_by_characters(text: str) -> int:
    if not text:
        return 0
    return max(1, (len(text) + _CHARS_PER_TOKEN_ESTIMATE - 1) // _CHARS_PER_TOKEN_ESTIMATE)


def count_tokens(text: str, target_model: str, settings: Settings | None = None) -> TokenCount | None:
    """Count tokens for a prompt aimed at ``target_model``.

    Args:
        text: the prompt text. Never logged, never stored.
        target_model: ``chatgpt`` | ``claude`` | ``gemini`` | ``generic``.
        settings: optional; reserved for choosing a provider-specific counter later.

    Returns:
        A `TokenCount` for a ChatGPT target, whose ``method`` is ``estimated``. For
        Claude, Gemini and generic targets this returns ``None``: the only encoder
        available is OpenAI's, and presenting its count as a Claude or Gemini total
        would be a guess dressed up as a measurement. The UI shows "Unavailable".
    """
    if target_model != "chatgpt":
        # No honest counter exists for these targets, so there is no number to give.
        return None

    if not text:
        return TokenCount(tokens=0, method="estimated")

    encoder = _encoder(_OPENAI_ENCODING)
    if encoder is not None:
        try:
            return TokenCount(tokens=len(encoder.encode(text)), method="estimated")
        except Exception:  # pragma: no cover - defensive
            logger.warning("Tokenizer failed; falling back to a character estimate.")

    return TokenCount(tokens=_estimate_by_characters(text), method="estimated")


def compute_savings(
    original: TokenCount | None, optimized: TokenCount | None
) -> dict[str, object]:
    """Return the token metrics for a result, or nulls when they cannot be computed.

    ``reductionPercent`` may be negative: a rewritten prompt that is longer reports
    growth rather than hiding it. When either side is unavailable (a non-ChatGPT
    target), every number is ``None`` rather than a partial or invented figure.
    """
    if original is None or optimized is None:
        return {
            "originalTokenCount": None,
            "optimizedTokenCount": None,
            "tokensSaved": None,
            "reductionPercent": None,
            "tokenCountMethod": None,
        }

    original_tokens = original.tokens
    optimized_tokens = optimized.tokens

    saved = original_tokens - optimized_tokens

    if original_tokens <= 0:
        reduction: float | None = None
    else:
        reduction = round((saved / original_tokens) * 100, 1)

    # Mixed methods must not be presented as provider-reported overall.
    method: TokenMethod | None
    if original.method == optimized.method:
        method = original.method
    else:
        method = "estimated"

    return {
        "originalTokenCount": original_tokens,
        "optimizedTokenCount": optimized_tokens,
        "tokensSaved": saved,
        "reductionPercent": reduction,
        "tokenCountMethod": method,
    }
