"""Protected-detail detection for cloud rewrites.

The cloud model is asked to keep code, URLs, numbers and hard constraints intact, but
"asked" is not "verified". This module is the verification half, ported from the rule
engine's checks in ``extension/lib/rules.ts`` so both paths agree on what counts as a
protected detail:

* fenced code blocks, inline code, URLs, email addresses, ``{{placeholders}}`` and
  double-quoted strings must survive verbatim;
* every number in the original must still appear, as a multiset, so "5" cannot become
  "3" and dropping one of two "5"s is caught;
* hard constraint words (must, never, only, exactly, …) may not disappear.

Findings are reported as fixed category labels, never as prompt text. A dropped number
is reported as ``"number"``, not as its value, so a finding can be logged or returned
without leaking the prompt.
"""

from __future__ import annotations

import re
from collections import Counter

# Private-use delimiters, matching the extension's protector. They cannot occur in a
# normal prompt, so a masked span can never be mistaken for prose.
_OPEN = "\uE000"
_CLOSE = "\uE001"

_PROTECTED_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("code fence", re.compile(r"```[\s\S]*?```")),
    ("inline code", re.compile(r"`[^`\n]+`")),
    ("URL", re.compile(r"https?://[^\s<>\"')\]]+")),
    ("email address", re.compile(r"\b[\w.+-]+@[\w-]+\.[\w.-]+\b")),
    ("placeholder", re.compile(r"\{\{[\s\S]*?\}\}")),
    ("quoted string", re.compile(r"\"([^\"\\\n]|\\.)*\"")),
)

_NUMBER_PATTERN = re.compile(r"\d+(?:[.,]\d+)*%?")

# Words that carry a hard requirement. Losing one changes what the user asked for.
# Kept identical to the extension's list so the two engines cannot disagree.
CONSTRAINT_WORDS: tuple[str, ...] = (
    "must",
    "never",
    "only",
    "exactly",
    "unless",
    "always",
    "required",
    "do not",
    "don't",
    "cannot",
    "can't",
    "at least",
    "at most",
)


def _protected_spans(text: str) -> list[tuple[str, str]]:
    """Return ``(kind, span)`` for every protected span, masked in the documented order.

    Masking as we go mirrors the extension: a fenced block is consumed before inline
    code is looked for, so the backticks inside it are not counted twice.
    """
    spans: list[tuple[str, str]] = []
    working = text
    for kind, pattern in _PROTECTED_PATTERNS:
        def _capture(match: re.Match[str], kind: str = kind) -> str:
            spans.append((kind, match.group(0)))
            return f"{_OPEN}{len(spans) - 1}{_CLOSE}"

        working = pattern.sub(_capture, working)
    return spans


def find_lost_content(original: str, candidate: str) -> list[str]:
    """Return human-readable categories of detail the rewrite dropped.

    An empty list means the candidate kept everything this check knows how to verify.
    The labels are deliberately content-free: they can be logged, returned to the
    client, or used in a retry instruction without echoing the prompt.
    """
    if not original or not candidate:
        return []

    lost: list[str] = []

    before = Counter(_NUMBER_PATTERN.findall(original))
    after = Counter(_NUMBER_PATTERN.findall(candidate))
    if any(after[value] < count for value, count in before.items()):
        lost.append("number")

    original_lower = original.lower()
    candidate_lower = candidate.lower()
    for word in CONSTRAINT_WORDS:
        had = original_lower.count(word)
        if had and candidate_lower.count(word) < had:
            # The word itself comes from a fixed list, so naming it leaks nothing.
            lost.append(f"constraint {word!r}")

    seen_kinds: set[str] = set()
    for kind, span in _protected_spans(original):
        if span not in candidate and kind not in seen_kinds:
            seen_kinds.add(kind)
            lost.append(kind)

    return lost
