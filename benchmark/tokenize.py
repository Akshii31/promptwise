#!/usr/bin/env python3
"""Real tokenizer for the benchmark.

The extension itself has no tokenizer; the real counts live in the backend, which uses
`tiktoken` with the `o200k_base` encoding (the gpt-4o-mini family). This script is the
single place that owns those counts, so the benchmark never falls back to a heuristic.

Reads JSON lines of {"id", "text"} on stdin, writes {"id", "tokens"} on stdout.
Exits non-zero if tiktoken or the encoding data is unavailable, because a silent
fallback to "4 characters per token" is exactly what this benchmark must not do.
"""

from __future__ import annotations

import json
import sys


def main() -> int:
    try:
        import tiktoken
    except Exception as exc:  # pragma: no cover - dependency error
        print(f"tiktoken is unavailable: {type(exc).__name__}", file=sys.stderr)
        return 2

    try:
        encoder = tiktoken.get_encoding("o200k_base")
    except Exception as exc:  # pragma: no cover - data missing
        print(f"o200k_base encoding is unavailable: {type(exc).__name__}", file=sys.stderr)
        return 2

    out = []
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        payload = json.loads(line)
        out.append(
            {"id": payload["id"], "tokens": len(encoder.encode(payload["text"]))}
        )

    json.dump(out, sys.stdout)
    sys.stdout.write("\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
