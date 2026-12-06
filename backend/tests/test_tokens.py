"""Token counting and savings arithmetic.

These tests never call a provider. They assert the rules that keep the numbers honest:
the method label, the negative-savings case, and the zero-original case.
"""

from __future__ import annotations

from app.services.tokens import (
    TokenCount,
    _estimate_by_characters,
    compute_savings,
    count_tokens,
)


def test_empty_text_counts_zero() -> None:
    count = count_tokens("", "chatgpt")
    assert count is not None
    assert count.tokens == 0


def test_unavailable_counts_produce_all_nulls_not_partial_numbers() -> None:
    """A non-ChatGPT target must render four "Unavailable" cells, never a guess."""
    metrics = compute_savings(None, None)

    assert metrics["originalTokenCount"] is None
    assert metrics["optimizedTokenCount"] is None
    assert metrics["tokensSaved"] is None
    assert metrics["reductionPercent"] is None
    assert metrics["tokenCountMethod"] is None


def test_one_missing_side_is_still_all_nulls() -> None:
    metrics = compute_savings(TokenCount(100, "estimated"), None)

    assert metrics["originalTokenCount"] is None
    assert metrics["tokensSaved"] is None


def test_counts_are_never_labelled_provider_reported_without_a_provider() -> None:
    count = count_tokens("Write a haiku about autumn.", "chatgpt")
    assert count is not None
    assert count.method == "estimated", "chatgpt"
    assert count.label == "estimated"


def test_non_chatgpt_targets_have_no_honest_count() -> None:
    """Only OpenAI's encoder is available, so other targets must say "unknown"."""
    for model in ("claude", "gemini", "generic"):
        assert count_tokens("Write a haiku about autumn.", model) is None, model


def test_a_longer_prompt_counts_more_tokens() -> None:
    short = count_tokens("Summarize this.", "chatgpt")
    long = count_tokens("Summarize this in detail, with three examples and a summary.", "chatgpt")
    assert short is not None and long is not None
    assert long.tokens > short.tokens


def test_character_fallback_is_documented_and_never_zero_for_text() -> None:
    assert _estimate_by_characters("abc") == 1
    assert _estimate_by_characters("a" * 4000) == 1000


def test_missing_tokenizer_falls_back_and_still_says_estimated(
    monkeypatch,
) -> None:
    """If tiktoken cannot load, counting must degrade honestly rather than lie."""
    import app.services.tokens as tokens_module

    monkeypatch.setattr(tokens_module, "_encoder", lambda _name: None)
    count = count_tokens("Write a haiku about autumn.", "chatgpt")

    assert count is not None
    assert count.tokens == _estimate_by_characters("Write a haiku about autumn.")
    assert count.method == "estimated"


def test_empty_text_is_zero_bytes_not_a_guess() -> None:
    empty = count_tokens("", "chatgpt")
    assert empty is not None
    assert empty.tokens == 0
    assert _estimate_by_characters("") == 0


def test_empty_text_is_unavailable_for_a_non_chatgpt_target() -> None:
    """Unavailable wins over "zero": there is still no Claude counter to report."""
    assert count_tokens("", "claude") is None


def test_savings_are_computed_from_the_two_counts() -> None:
    metrics = compute_savings(TokenCount(100, "estimated"), TokenCount(60, "estimated"))

    assert metrics["originalTokenCount"] == 100
    assert metrics["optimizedTokenCount"] == 60
    assert metrics["tokensSaved"] == 40
    assert metrics["reductionPercent"] == 40.0
    assert metrics["tokenCountMethod"] == "estimated"


def test_growth_is_reported_as_negative_savings() -> None:
    """A prompt that got longer must not be dressed up as a saving."""
    metrics = compute_savings(TokenCount(50, "estimated"), TokenCount(80, "estimated"))

    assert metrics["tokensSaved"] == -30
    assert metrics["reductionPercent"] == -60.0


def test_identical_prompts_report_zero_reduction_not_null() -> None:
    metrics = compute_savings(TokenCount(42, "estimated"), TokenCount(42, "estimated"))

    assert metrics["tokensSaved"] == 0
    assert metrics["reductionPercent"] == 0.0


def test_zero_original_reports_null_percentage_but_real_counts() -> None:
    metrics = compute_savings(TokenCount(0, "estimated"), TokenCount(5, "estimated"))

    assert metrics["originalTokenCount"] == 0
    assert metrics["reductionPercent"] is None


def test_mixed_methods_degrade_to_estimated() -> None:
    """A blended metric must never claim to be provider-reported."""
    metrics = compute_savings(
        TokenCount(100, "provider_reported"),
        TokenCount(80, "estimated"),
    )

    assert metrics["tokenCountMethod"] == "estimated"


def test_provider_reported_is_preserved_when_both_sides_agree() -> None:
    metrics = compute_savings(
        TokenCount(100, "provider_reported"),
        TokenCount(80, "provider_reported"),
    )

    assert metrics["tokenCountMethod"] == "provider_reported"
