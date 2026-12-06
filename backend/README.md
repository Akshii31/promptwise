# PromptWise backend

FastAPI service that rewrites prompts for the PromptWise Chrome extension.

It exposes exactly one optimizer endpoint, verifies Firebase ID tokens, calls OpenAI
with a server-side key, and returns a validated result. Prompts are held in memory for a
single request and are never persisted or logged.

| Method | Path | Auth | Purpose |
| --- | --- | --- | --- |
| `GET` | `/health` | none | Liveness check |
| `POST` | `/v1/optimize` | Firebase bearer token | Optimize a prompt |
| `GET` | `/v1/auth/me` | Firebase bearer token | Confirm a token and return its `uid` |

## Prerequisites

- Python 3.11 or newer.
- Windows PowerShell (the commands below use PowerShell syntax).
- A Firebase project and an OpenAI API key for live optimization.

## 1. Create and activate the virtual environment

```powershell
cd C:\Users\ammun\Projects\promptwise\backend
py -3.12 -m venv .venv
.\.venv\Scripts\Activate.ps1
```

If PowerShell blocks activation scripts, allow it for this terminal only:

```powershell
Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass
.\.venv\Scripts\Activate.ps1
```

The virtual environment lives at `backend\.venv` and is git-ignored.

## 2. Install dependencies

```powershell
python -m pip install --upgrade pip
python -m pip install -r requirements.txt
```

## 3. Configure the environment

```powershell
Copy-Item .env.example .env
```

Edit `backend\.env`. `.env` is git-ignored; `.env.example` contains placeholders only.

### Core settings

| Variable | Default | Purpose |
| --- | --- | --- |
| `PROMPTWISE_ENV` | `development` | `development`, `test`, `staging`, or `production` |
| `APP_NAME` | `PromptWise API` | OpenAPI title |
| `BACKEND_HOST` | `127.0.0.1` | Bind host used by `python -m app` |
| `BACKEND_PORT` | `8000` | Bind port used by `python -m app` |
| `LOG_LEVEL` | `INFO` | `DEBUG`, `INFO`, `WARNING`, `ERROR`, `CRITICAL` |
| `DOCS_ENABLED` | `true` in development, `false` in production | `/docs`, `/redoc`, `/openapi.json` |
| `CORS_ALLOWED_ORIGINS` | empty | Comma-separated exact origins; wildcards are rejected |
| `CORS_ALLOWED_ORIGIN_REGEX` | Chrome extension pattern outside production | Optional origin regex |

### Optimization settings

| Variable | Default | Purpose |
| --- | --- | --- |
| `OPENAI_API_KEY` | empty | Required in staging and production; startup fails without it |
| `OPENAI_MODEL` | `gpt-4o-mini` | Model used to rewrite prompts |
| `OPENAI_TIMEOUT_SECONDS` | `30` | Per-request provider timeout |
| `MAX_INPUT_CHARS` | `4000` | Prompt length limit; must match `PROMPT_MAX_CHARS` in the extension |
| `MAX_OUTPUT_CHARS` | `40000` | Hard cap on the returned prompt |

### Rate limits

| Variable | Default | Purpose |
| --- | --- | --- |
| `RATE_LIMIT_PER_USER` | `20` | Requests allowed per user per window; `0` disables |
| `RATE_LIMIT_PER_USER_WINDOW` | `60` | Window length in seconds |
| `RATE_LIMIT_PER_IP` | `60` | Requests allowed per address per window; `0` disables |
| `RATE_LIMIT_PER_IP_WINDOW` | `60` | Window length in seconds |

A rejected request returns `429` with an `error.code` of `rate_limited` and a
`Retry-After` header, which the extension's HTTP service already maps to a retryable
"usage limit" message.

Two limits, for two different jobs:

- **Per user** is checked after authentication, keyed on the server-verified uid, and
  before the provider is called. A rejected request therefore costs no provider tokens
  — `test_rate_limit.py` asserts the provider call count to prove it.
- **Per address** runs at the ASGI layer before routing, so an unauthenticated flood is
  rejected without authentication doing work.

Both are a sliding window, so a caller cannot burst twice the limit across a window
boundary.

**Known limitation, stated plainly:** the counters are in memory, so the limit applies
per process. `uvicorn --workers 4` yields roughly four times the configured rate, and a
restart clears them. A shared store (Redis or similar) is required for a true global
limit; this implementation does not pretend otherwise.

### Monthly quota

The rate limit stops a burst. The quota stops a slow drip from becoming a large bill.

| Variable | Default | Purpose |
| --- | --- | --- |
| `QUOTA_MONTHLY_LIMIT` | `1000` | Optimizations per user per UTC calendar month; `0` disables |
| `QUOTA_BACKEND` | `memory` | `memory` or `sqlite` |
| `QUOTA_DB_PATH` | `quota.db` | SQLite file when the backend is `sqlite` |

A request reserves its slot **before** the provider is called, so concurrent requests
cannot both take the last free slot. If the provider fails, or the prompt is rejected
before reaching it, the slot is **refunded** — the user is not charged for a rewrite they
never received. `test_quota_route.py` asserts both the refund and that an over-quota
request never reaches the provider.

Exceeding the quota returns `429` with `error.code: "rate_limited"` and a message stating
the limit, current usage, and reset time. The client already treats a `429` as a retryable
"usage limit", so no extension change was needed.

What is stored: one row of `(period, uid, used)`. No prompt, no token, no email.

**Backends.** `memory` is process-local and resets on restart, so it is *not* a real
monthly cap — the app logs a warning if staging or production runs with it. Use
`sqlite` for a real deployment: the counter survives restarts and is shared by every
worker using the same file, and `BEGIN IMMEDIATE` serialises the read-check-increment so
two workers cannot both grant the last slot.

### Firebase settings

| Variable | Purpose |
| --- | --- |
| `FIREBASE_PROJECT_ID` | Firebase project that issued the ID tokens |
| `FIREBASE_CREDENTIALS_FILE` | Path to a service-account JSON file |
| `GOOGLE_APPLICATION_CREDENTIALS` | Same, via Application Default Credentials |

Without any of these the app still starts in development and test, but every
authenticated request returns `503 service_unavailable`. In staging and production a
missing provider key is a startup error, not a runtime surprise.

Invalid values fail fast at startup with a `ConfigurationError`, for example an unknown
`PROMPTWISE_ENV`, a port outside 1–65535, or a wildcard origin.

### CORS notes

- Credentials are disabled; authentication uses the `Authorization` header.
- Development defaults allow any Chrome extension origin
  (`^chrome-extension://[a-p]{32}$`) because unpacked extension IDs vary. To lock it to
  your installed extension, set `CORS_ALLOWED_ORIGINS=chrome-extension://<your-id>` and
  remove or narrow `CORS_ALLOWED_ORIGIN_REGEX`.
- Production defaults to no origins and no regex. Set explicit origins there.
- `*` is rejected everywhere.

## 4. Start the API

From `backend\` with the virtual environment active:

```powershell
python -m app --reload
```

- API: <http://127.0.0.1:8000/health>
- Swagger UI: <http://127.0.0.1:8000/docs>

```powershell
Invoke-RestMethod http://127.0.0.1:8000/health
```

```text
status    application
------    -----------
healthy   PromptWise
```

Point the extension at this origin with `WXT_API_BASE_URL=http://127.0.0.1:8000`.

## 5. Run the tests

```powershell
python -m pytest
```

The suite needs no network access and no keys: every provider response is mocked through
`_OpenAIService._create_response`, and every ID token is replaced with a fixture.

- `test_optimize.py` — endpoint behaviour: auth, validation, provider failure modes, and
  result shaping.
- `test_tokens.py` — counting honesty rules, including negative savings.
- `test_contract.py` — the exact JSON keys the extension parses.
- `test_health.py`, `test_config.py` — health, routing, CORS, and environment parsing.

## Token counting

`app/services/tokens.py` counts with OpenAI's `o200k_base` encoder via `tiktoken`.

- The count runs locally through `tiktoken`'s `o200k_base` encoder, so no provider issues
  it and it is always labelled `estimated`. It is never labelled `provider_reported`.
- On a cold start `tiktoken` fetches its ~3.6 MB encoding table over HTTPS and caches
  it (2-3 s for the first count, then instant). A host with no outbound network needs the
  cache warmed, or counting falls back to the character estimate below.
- If `tiktoken` is unavailable it falls back to a documented 4-characters-per-token
  estimate, still labelled `estimated`.
- Savings are computed from the text that actually ships. A prompt that grew returns
  negative `tokensSaved` and negative `reductionPercent`; it is never clamped to zero.
- An unchanged prompt reports `0` saved, not `null`.

The extension renders these values, so the field names are part of the contract and are
asserted in `test_contract.py`.

## Structure

```text
backend/
  app/
    main.py                     application factory, CORS, lifespan
    __main__.py                 `python -m app` runner
    api/
      errors.py                 JSON error envelope and handlers
      routes/health.py          GET /health
      routes/optimize.py        POST /v1/optimize
      routes/auth.py            GET /v1/auth/me
    core/
      config.py                 environment settings and validation
      firebase.py               Admin SDK init and ID-token verification
      security.py               `CurrentUser` dependency
      logging.py                logging setup (no prompt content)
    schemas/                    request and response models
    services/
      optimization.py           provider call, result shaping, validation
      tokens.py                 token counting and savings arithmetic
  tests/
  requirements.txt
  .env.example
```

## Privacy and security rules

- A prompt is accepted, processed in memory, and returned. It is never written to a
  database, file, cache, or log, including on error paths.
- Request bodies are never logged. Log lines record counts, durations, and lengths only.
- Validation errors return location, message, and type — not the submitted text.
- The OpenAI key lives on the server only. It is never sent to, or bundled in, the
  extension.
- Firebase ID tokens are verified server-side on every request; an invalid token yields
  `401` and is never echoed back in a response.
- Secrets belong in `.env` (ignored) or the process environment, never in code.

## Not yet implemented

A per-month quota **shared across machines** (the SQLite backend covers one host; a
multi-host deployment needs a networked store), billing, and structural validation
beyond provider warnings. The deterministic rule engine has since been implemented on
the extension side — see `extension/lib/rules.ts`.
