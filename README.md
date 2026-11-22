# PromptWise

Make prompts smarter, shorter and more token-efficient without losing what matters.

PromptWise is a free, ad-supported Chrome extension (Manifest V3) that rewrites a pasted
prompt into a shorter, clearer version, shows the token difference, and explains what
changed. Prompts are processed temporarily and are never stored.

## Status

Phase 2 complete: functional frontend. The popup and side panel share one optimizer
workspace with a prompt editor (character counter, limit, clear), target model and mode
selectors, explicit loading/error states, and a reusable results view with copy support.

Optimization itself is not connected yet. The service layer performs no network request,
so pressing **Optimize prompt** reports that the service is unavailable and keeps the
prompt in the panel. The UI deliberately contains no simulated results or token savings.

Phase 3 complete: FastAPI backend foundation in `backend/` with `GET /health`,
environment-based configuration, an explicit CORS allow-list, consistent JSON error
responses, and a Pytest suite. It has no AI provider, database, or prompt storage yet,
and the extension does not call it.

Not yet implemented: authentication, optimization endpoints, AI integration, token
counting, rate limiting, advertising.

## Repository layout

```
promptwise/
  extension/    WXT + React + TypeScript + Tailwind extension (popup + side panel)
  backend/      FastAPI service (health endpoint and foundation)
  docs/         Architecture, plan, privacy drafts
```

## Extension commands

Run from `extension/`:

```bash
npm install        # installs dependencies and runs `wxt prepare`
npm run dev        # Chrome dev build with HMR
npm run compile    # TypeScript check (tsc --noEmit)
npm test           # component tests (Vitest + jsdom + Testing Library)
npm run build      # production build -> .output/chrome-mv3
npm run zip        # packaged extension for the Chrome Web Store
```

Load the unpacked extension: open `chrome://extensions`, enable Developer mode,
choose **Load unpacked**, and select `extension/.output/chrome-mv3`.

## Backend commands

Run from `backend/` (Windows PowerShell, virtual environment active):

```powershell
py -3.14 -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install -r requirements.txt
Copy-Item .env.example .env
python -m app --reload   # http://127.0.0.1:8000/health, docs at /docs
python -m pytest
```

See `backend/README.md` for configuration, CORS rules, and the full command reference.

## Privacy

PromptWise does not persist prompt text, and no prompt content is used for advertising or
analytics. In this phase prompts never leave the browser at all: the optimize action has no
network call behind it and prompt text is held only in the open panel's memory. The
backend accepts no prompt data yet and does not log request bodies. Once optimization is
implemented, prompts will be sent temporarily and never persisted.
