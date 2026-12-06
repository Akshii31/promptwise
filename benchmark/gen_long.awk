# Generates benchmark/long_prompts.jsonl without Python.
# Run from the repository root:  awk "$(cat benchmark/gen_long.awk)"
# Payloads are raw pasted text (not fenced), because fenced code is deliberately
# never compressed by the engine.
BEGIN {
  out = "benchmark/long_prompts.jsonl"
  printf "" > out
  close(out)

  emit("L01", "Please review this pasted export and list the rows that look malformed. Keep every field name exactly as it is.\n\n" json_dataset(34))
  emit("L02", "Here is the full export from the warehouse sync. Please check it for duplicate ids and tell me what is wrong.\n\n" json_dataset(36))
  emit("L03", "Please summarize this upload window and name the most common failure. Do not guess at anything not in the text.\n\n" log_run(117))
  emit("L04", "This is the retry storm from last night. Please tell me how many attempts failed and whether the backoff helped.\n\n" log_run(112))
  emit("L05", "Please explain the most likely cause of this traceback and where to look first.\n\n" stack_trace(20))
  emit("L06", "Please explain the most likely cause of this traceback and where to look first.\n\n" stack_trace(32))
  emit("L07", "A teammate pasted the same checklist once per environment. Please review it once and tell me if any step is missing.\n\n" dup_blocks(10))
  emit("L08", "The same JSON was pasted once per region. Please check it for consistency and tell me if any region differs.\n\n" dup_json(10))
  emit("L09", "Please add a rate limit to the upload endpoint as described, and keep the wording of the rule the same.\n\n" repeat_request(11))
  emit("L10", "Here is the sync export plus the failures from the same run. Please tell me which rows failed and why.\n\n" json_dataset(22) "

" log_run(30))
}

function emit(id, body) {
  print "{\"id\":\"" id "\",\"category\":\"long_payload\",\"prompt\":\"" esc(body) "\"}" >> out
}

# Wrap a multi-line payload into a single JSON string, one character at a time so no
# awk replacement-string escaping surprises a backslash.
function esc(s,   out, i, ch) {
  out = ""
  for (i = 1; i <= length(s); i++) {
    ch = substr(s, i, 1)
    if (ch == "\\") out = out "\\\\"
    else if (ch == "\"") out = out "\\\""
    else if (ch == "\n") out = out "\\n"
    else if (ch == "\t") out = out "\\t"
    else if (ch == "\r") out = out ""
    else out = out ch
  }
  return out
}

function json_dataset(count,   i, rows, s, act, region) {
  s = "{\n  \"items\": ["
  for (i = 1; i <= count; i++) {
    if (i % 3 == 0) act = "false"; else act = "true"
    region = "eu-" (i % 3)
    rows = "    {\n      \"id\": " i ", \"name\": \"item-" pad3(i) "\", \"active\": " act ", \"score\": " fmt2(i * 1.25) ", \"tags\": [\"tag" (i % 4) "\", \"tag" ((i + 1) % 4) "\"],\n      \"meta\": {\"region\": \"" region "\", \"retries\": " (i % 5) ", \"owner\": \"team-" (i % 6) "\", \"note\": \"checked in batch " (i % 9) "\"}\n    }"
    if (i == 1) s = s "\n" rows
    else s = s ",\n" rows
  }
  s = s "\n  ],\n  \"total\": " count ",\n  \"generated\": \"2024-01-01T10:00:00Z\"\n}"
  return s
}

function pad3(n) {
  if (n < 10) return "00" n
  if (n < 100) return "0" n
  return "" n
}

function fmt2(x,   whole, frac) {
  whole = int(x)
  frac = int((x - whole) * 100 + 0.5)
  if (frac < 10) return whole ".0" frac
  return whole "." frac
}

# Runs of consecutive lines whose only difference is the timestamp, so the engine can
# collapse them while keeping the first and last stamps.
function log_run(count,   i, s, stamp, line, body, runLeft, runBody) {
  s = ""
  runLeft = 0
  for (i = 0; i < count; i++) {
    if (runLeft == 0) {
      if (i % 25 < 9) runBody = "WARN retrying upload to edge-" (i % 4) " status=503"
      else if (i % 25 < 18) runBody = "ERROR upload failed for tenant-" (i % 5) " code=E_TIMEOUT"
      else runBody = "INFO batch flushed rows=" (30 + (i % 7)) " dur=0." (i % 9) "s"
      runLeft = 6 + (i % 6)
    }
    stamp = "2024-02-01T" pad2(10 + int(i / 60)) ":" pad2(i % 60) ":00Z"
    line = stamp " " runBody
    if (i > 0) s = s "\n"
    s = s line
    runLeft = runLeft - 1
  }
  return s
}

function pad2(n) {
  if (n < 10) return "0" n
  return "" n
}

function stack_trace(depth,   i, s) {
  s = "Traceback (most recent call last):"
  for (i = 0; i < depth; i++) {
    s = s "\n  File \"/srv/app/module_" i ".py\", line " (100 + i) ", in handler_" i "\n    return step_" i "(payload, options)"
  }
  s = s "\nValueError: invalid literal for int() with base 10: 'abc'"
  return s
}

function dup_blocks(repeat,   i, s, block) {
  block = "Environment checklist:\nPlease follow the release checklist exactly. Confirm the migration has run, confirm the feature flag is off, confirm the rollback script works, and confirm the on-call engineer knows the change window. Do not skip any step and do not reorder them."
  s = ""
  for (i = 0; i < repeat; i++) {
    if (i > 0) s = s "\n\n"
    s = s block
  }
  return s
}

function dup_json(repeat,   i, s, block) {
  block = "{\n  \"service\": \"billing\",\n  \"region\": \"eu-central\",\n  \"steps\": [\"migrate\", \"warm\", \"switch\", \"verify\"],\n  \"retries\": 3,\n  \"owner\": \"payments-oncall\"\n}"
  s = ""
  for (i = 0; i < repeat; i++) {
    if (i > 0) s = s "\n\n"
    s = s block
  }
  return s
}

function repeat_request(repeat,   i, s, line) {
  line = "Add a rate limit of 20 requests per minute per user to the upload endpoint, and return 429 with a Retry-After header when it is exceeded. Keep the existing auth checks and do not change the response body for successful uploads."
  s = ""
  for (i = 0; i < repeat; i++) {
    if (i > 0) s = s "\n\n"
    s = s line
  }
  return s
}
