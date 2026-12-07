# PromptWise

Make prompts smarter, shorter and more token-efficient without losing what matters.

PromptWise is a free, ad-supported Chrome extension (Manifest V3) that rewrites a pasted
prompt into a shorter, clearer version, shows the token difference, and explains what
changed. Prompts are processed temporarily and are never stored.

## Status

Phases 1–2B are complete: the extension is wired to an authenticated backend, and
sign-in is centralised in the background worker.

Working today:

- **Offline engine** — a deterministic rule engine in `extension/lib/rules.ts` that needs
  no account and no network. It protects code, URLs, quoted strings and placeholders,
  applies documented rewrites, then verifies nothing important was lost and reverts if it
  was.
- **Google sign-in** — one implementation, owned by the background worker, shared by the
  popup and the side panel (`chrome.identity` + `signInWithCredential`).
- **Backend verification** — a session is only shown as signed in after
  `GET /v1/auth/me` accepts the Firebase ID token.
- **`POST /v1/optimize`** — authenticated with a Firebase ID token, structured OpenAI
  output validated before it leaves the server. Prompts are never logged or stored.
- **Abuse controls** — per-user and per-IP sliding-window rate limits, plus a monthly
  per-user quota and an optional service-wide monthly cap, both checked and consumed in
  one atomic step, with a refund on provider failure.

Optimization is live end-to-end **when the backend has `OPENAI_API_KEY` and Firebase
credentials**. Without them the backend returns 503 and the UI says so; the extension
never fabricates a result. Token counts are ChatGPT-only estimates, labelled as such;
Claude, Gemini and generic targets show "Unavailable" rather than a guess.

When a rewrite would drop a protected detail (a number, constraint word, code, URL,
email or placeholder), the backend retries once. If the retry is still unsafe it returns
the user's exact original prompt, flagged, with zero tokens saved.

Not yet done: real Google sign-in has not been tested against a live Firebase project,
nothing is deployed (no commit, no host), and the rate limiter and default quota store
are per-process — see the report notes in `backend/README.md` and `extension/README.md`.
The step-by-step manual check for a packaged Chrome build, with the `.env` values and
console setup, is in [`docs/MANUAL_CHECKS.md`](docs/MANUAL_CHECKS.md).

## Repository layout

```
promptwise/
  extension/    WXT + React + TypeScript + Tailwind extension (popup + side panel)
  backend/      FastAPI service (optimize endpoint, Firebase auth, OpenAI provider)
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
py -3.12 -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install -r requirements.txt
Copy-Item .env.example .env   # set OPENAI_API_KEY and the Firebase values
python -m app --reload        # http://127.0.0.1:8000/health, docs at /docs
python -m pytest
```

Then set `WXT_API_BASE_URL=http://127.0.0.1:8000` in `extension/.env` and rebuild the
extension. See `backend/README.md` for every setting and `extension/README.md` for the
sign-in setup.

## Privacy

PromptWise never stores your prompts.

- **In the browser:** prompt text lives only in the panel's memory and the outgoing
  request. It is not written to `chrome.storage`, IndexedDB, logs, or analytics.
- **In transit:** the prompt is sent over HTTPS to the PromptWise API, and from there to
  the configured AI provider (OpenAI) to be rewritten. Both see the text transiently.
- **On the server:** it is held in memory for the duration of one request, then
  discarded. It is not written to a database, a file, a cache, or a log — including on
  error paths. The service logs counts and durations, never content.
- **In advertising:** prompt text is never sent to an advertising provider and is never
  used for ad targeting.

The AI provider's own data-retention policy applies to what it receives; PromptWise does
not claim that a third-party provider ignores the request. See
[the OpenAI API data policy](https://platform.openai.com/docs/guides/your-data) for
current terms.

## Run it locally in 5 steps

1. **Start the backend**
   ```bash
   cd backend
   python -m app check_env
   # Set missing vars from .env.example
   python -m app --reload
   # Verify: http://127.0.0.1:8000/health
   ```

2. **Check WXT environment variables**
   ```bash
   cd extension
   npm run check:wxt
   # Set missing WXT_* vars
   ```

3. **Install and run the extension**
   ```bash
   cd extension
   npm install
   npm run dev
   # Load unpacked at chrome://extensions
   ```

4. **Test the optimization flow**
   - Paste a prompt in the extension popup
   - View the before/after comparison
   - Verify token savings and protected details
   ```

5. **Run the full suite**
   ```bash
   # Backend
   cd backend && python -m pytest
   # Extension
   cd extension && npm test
   ```
