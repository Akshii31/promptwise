#!/usr/bin/env python3
"""Generate the long synthetic prompts (500-3000 tokens each) for the benchmark.

Written as a generator rather than 10 hand-typed blobs so the shape is reproducible and
nothing is copied from a real system. Every value is invented: fake hosts, fake users,
fake stack frames.

Run: python3 benchmark/make_long_prompts.py > benchmark/long_prompts.jsonl
"""

from __future__ import annotations

import json

CATEGORY = "long_payload"


def json_payload(count: int) -> str:
    rows = [
        {
            "id": index,
            "name": f"item-{index:03d}",
            "active": index % 3 != 0,
            "score": round(index * 1.25, 2),
            "tags": [f"tag{index % 4}", f"tag{(index + 1) % 4}"],
            "meta": {"region": f"eu-{index % 3}", "retries": index % 5},
        }
        for index in range(1, count + 1)
    ]
    body = json.dumps({"items": rows, "total": count}, indent=2)
    return (
        "Please review this exported dataset and tell me which rows look malformed. "
        "Keep the field names exactly as they are.\n"
        "```json\n" + body + "\n```"
    )


def log_run(count: int) -> str:
    lines = []
    for index in range(count):
        stamp = f"2024-01-01T10:{index // 60:02d}:{index % 60:02d}Z"
        if index % 7 == 0:
            lines.append(f"{stamp} ERROR upload failed attempt={index % 3} host=edge-{index % 4}")
        else:
            lines.append(f"{stamp} WARN retrying upload attempt={index % 3} host=edge-{index % 4}")
    return (
        "Please summarize what happened in this log excerpt and name the most common "
        "failure. Do not guess at anything that is not in the text.\n"
        "```\n" + "\n".join(lines) + "\n```"
    )


def stack_trace(depth: int) -> str:
    frames = []
    for index in range(depth):
        frames.append(
            f'  File "/srv/app/module_{index}.py", line {100 + index}, in handler_{index}\n'
            f'    return step_{index}(payload)'
        )
    frames.append("ValueError: invalid literal for int() with base 10: 'abc'")
    return (
        "Please explain the most likely cause of this traceback and where to look first.\n"
        "```\nTraceback (most recent call last):\n" + "\n".join(frames) + "\n```"
    )


def duplicated_blocks(repeat: int) -> str:
    block = (
        "Please follow the release checklist exactly. Confirm the migration has run, "
        "confirm the feature flag is off, confirm the rollback script works, and confirm "
        "the on-call engineer knows the change window. Do not skip any step and do not "
        "reorder them."
    )
    return (
        "Here is the checklist repeated for each environment. Please review it once and "
        "tell me if any step is missing.\n\n"
        + "\n\n".join([block] * repeat)
    )


def duplicated_json_block(repeat: int) -> str:
    block = json.dumps(
        {"service": "billing", "steps": ["migrate", "warm", "switch", "verify"], "retries": 3},
        indent=2,
    )
    return (
        "The same configuration was pasted once per region. Please check it for "
        "consistency and tell me if any region differs.\n\n"
        + "\n\n".join(["```json\n" + block + "\n```"] * repeat)
    )


def repeated_request_lines(repeat: int) -> str:
    line = (
        "Please add a rate limit of 20 requests per minute per user to the upload "
        "endpoint, and return 429 with a Retry-After header when it is exceeded."
    )
    return "\n".join([line] * repeat)


def main() -> None:
    entries = [
        ("L01", json_payload(60)),
        ("L02", json_payload(120)),
        ("L03", log_run(120)),
        ("L04", log_run(200)),
        ("L05", stack_trace(40)),
        ("L06", stack_trace(80)),
        ("L07", duplicated_blocks(12)),
        ("L08", duplicated_json_block(14)),
        ("L09", repeated_request_lines(26)),
        ("L10", json_payload(90) + "\n\n" + log_run(40)),
    ]

    for prompt_id, prompt in entries:
        print(json.dumps({"id": prompt_id, "category": CATEGORY, "prompt": prompt}))


if __name__ == "__main__":
    main()
