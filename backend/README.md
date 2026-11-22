# PromptWise backend

FastAPI service for PromptWise. This phase ships only a health endpoint, environment
configuration, CORS rules, and consistent error handling. There is no AI provider call,
no database, no cache, and no prompt storage.

## Prerequisites

- Python 3.11 or newer. Verified on Python 3.14.5 with FastAPI 0.162.0, Pydantic 2.14.2,
  Uvicorn 0.54.0, Pytest 9.2.0, and HTTPX 0.28.1.
- Windows PowerShell (the commands below use PowerShell syntax).

## 1. Create and activate the virtual environment

```powershell
cd C:\Users\ammun\Projects\promptwise\backend
py -3.14 -m venv .venv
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

Edit `backend\.env` as needed. Every setting is optional; defaults are safe for local
development. `.env` is git-ignored, and `.env.example` contains placeholders only.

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

Invalid values fail fast at startup with a `ConfigurationError`, for example an
unknown `PROMPTWISE_ENV`, a port outside 1–65535, or a wildcard origin.

### CORS notes

- Credentials are disabled; a future Firebase login uses an `Authorization` header.
- Development defaults allow any Chrome extension origin
  (`^chrome-extension://[a-p]{32}$`) because unpacked extension IDs vary. To lock it to
  your installed extension, set `CORS_ALLOWED_ORIGINS=chrome-extension://<your-id>` and
  remove or narrow `CORS_ALLOWED_ORIGIN_REGEX`.
- Production defaults to no origins and no regex. Set explicit origins there.
- `*` is rejected everywhere, so no wildcard can be combined with credentials.

## 4. Start the API

With the virtual environment active, from `backend\`:

```powershell
python -m app --reload
```

Without the reloader:

```powershell
python -m app
```

Equivalent explicit command:

```powershell
python -m uvicorn app.main:app --reload --host 127.0.0.1 --port 8000
```

- API: <http://127.0.0.1:8000/health>
- Swagger UI: <http://127.0.0.1:8000/docs>
- ReDoc: <http://127.0.0.1:8000/redoc>

Check it from PowerShell:

```powershell
Invoke-RestMethod http://127.0.0.1:8000/health
```

Expected output:

```text
status application
------ -----------
healthy PromptWise
```

## 5. Run the tests

```powershell
python -m pytest
```

`pytest.ini` sets the test path and makes the `app` package importable from `backend\`.
The suite uses FastAPI's `TestClient`, which is built on HTTPX, and enters the app's
lifespan so startup is exercised.

## Structure

```text
backend/
  app/
    main.py                 application factory, CORS, lifespan
    __main__.py             `python -m app` runner
    api/
      errors.py             shared JSON error envelope and handlers
      routes/health.py      GET /health
    core/
      config.py             environment settings and validation
      logging.py            logging setup (no prompt content)
    schemas/health.py       HealthResponse
    services/               reserved for the future optimization pipeline
  tests/
    test_health.py          health, routing errors, startup, CORS
    test_config.py          environment parsing and validation
  requirements.txt
  .env.example
```

## Privacy and security rules

- No prompt is accepted, logged, or stored in this phase; there is no prompt model,
  database, Redis, or Firebase integration yet.
- Request bodies are never logged. The 500 handler logs only method and path.
- Validation errors return location/message/type, not the submitted input.
- Secrets belong in `.env` (ignored) or the process environment, never in code.
- No AI provider key exists or is required yet.

## Future integration points

`app/services/` and `app/schemas/` are the extension points for the next phases:

1. Firebase authentication dependency (verifies bearer tokens, no prompt storage).
2. AI provider client using a server-side key.
3. Prompt analyzer, rule-based compressor, structural validator.
4. Model-specific token counters returning provider-reported or clearly labeled estimates.
5. Rate limiting middleware or dependency.

These are not implemented in Phase 3.
