"""Provider stand-in shared by tests that need the service to "succeed"."""

from __future__ import annotations


class _FakeProviderResponse:
    """Mimics the Responses API object: the service reads ``output_text`` only."""

    def __init__(self, text: str) -> None:
        self.output_text = text
