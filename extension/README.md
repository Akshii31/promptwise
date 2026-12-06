# PromptWise extension

Chrome Manifest V3 extension built with WXT, React, TypeScript and Tailwind CSS v4.

```bash
npm install        # installs dependencies and runs `wxt prepare`
npm run dev        # development build with HMR
npm run compile    # TypeScript check
npm test           # tests (Vitest + jsdom + Testing Library)
npm run build      # production build -> .output/chrome-mv3
```

## Configuration

Copy `.env.example` to `.env` and fill it in, then rebuild. Everything in it is public
and is compiled into the bundle — never put a secret there.

| Variable | Purpose |
| --- | --- |
| `WXT_FIREBASE_API_KEY` | Firebase web config (public) |
| `WXT_FIREBASE_AUTH_DOMAIN` | Firebase web config (public) |
| `WXT_FIREBASE_PROJECT_ID` | Firebase project, must match the backend |
| `WXT_FIREBASE_APP_ID` | Firebase web config (public) |
| `WXT_GOOGLE_OAUTH_CLIENT_ID` | OAuth client of type "Chrome extension" |
| `WXT_API_BASE_URL` | Backend origin, e.g. `http://127.0.0.1:8000` |

Optional, and empty by default:

| Variable | Purpose |
| --- | --- |
| `WXT_SPONSORSHIP_URL` | https link for the sponsored placement; empty means no placement |
| `WXT_SPONSORSHIP_NAME` | Partner name shown in the "Sponsored · …" label |
| `WXT_SPONSORSHIP_HEADLINE` | Sponsored headline text |
| `WXT_SPONSORSHIP_TEXT` | One supporting line |
| `WXT_SPONSORSHIP_CTA` | Link text, e.g. `Learn more` |

`WXT_API_BASE_URL` also determines the single `host_permissions` entry, so the
extension can reach that origin and no other. A non-localhost value must use `https`;
the build fails otherwise.

Without Firebase values the extension still builds and runs. Cloud mode is then
unavailable and the panel runs the offline engine, which needs no configuration.

## Engines

There are two, chosen with a toggle in the editor and remembered between panel opens.

| Engine | Account | Network | Token counts |
| --- | --- | --- | --- |
| Cloud | Required | `POST /v1/optimize` | Provider-reported, or `estimated` |
| Offline | None | None | Always `estimated` |

**Offline** runs the deterministic rule engine in `lib/rules.ts` inside the panel. It
protects code, URLs, quoted strings and placeholders, applies a fixed set of
documented rewrites, then verifies that no number, constraint word, code span or link
was lost. If a rewrite would lose anything it returns the original prompt unchanged
and says why — it never returns a shorter prompt that quietly dropped a requirement.

Its savings can be zero or negative, and it reports that honestly rather than clamping.
Storage holds only the engine choice (`promptwise.engine`), never prompt text.

## Flow

1. The panel reads the saved engine preference, or defaults by build: cloud when
   configured, offline otherwise.
2. **Offline** → the editor, immediately. No account, no network call.
3. **Cloud, signed out** → a sign-in panel, which also offers "Use offline mode
   instead" so a user without an account is not stuck.
4. Signing in asks the background worker to run the Google flow
   (`chrome.identity.launchWebAuthFlow` + `signInWithCredential`). The worker then
   verifies the Firebase ID token against `GET /v1/auth/me` before anyone is shown as
   signed in.
5. **Cloud, signed in** → the editor. Optimizing posts to `POST /v1/optimize` with the
   user's ID token as a bearer token, fetched from the worker per request.
6. The response is validated field by field before the results view renders it.

## Authentication

The **background worker is the only place sign-in happens**. The popup and the side
panel never touch Firebase or `chrome.identity`; they ask the worker for the session and
subscribe to its broadcasts. There is exactly one OAuth window even if a button is
pressed in both surfaces at once, and both surfaces always show the same account.

Firebase Auth does not sync a session between extension contexts through IndexedDB, so
a second owner would mean two divergent sessions. One owner also survives the popup
being destroyed whenever it loses focus — the worker stays alive while the reply channel
is open, which spans the OAuth window and the backend round trip.

`signed-in` is only published after `GET /v1/auth/me` accepts the token. A user who
exists in Firebase but is refused server-side is an error state, with copy explaining
that Google succeeded but the service did not confirm the session. Each failure has its
own heading: cancelled, consent denied, Google error, state mismatch, link failure,
service unreachable, session not accepted, unexpected response.

Tokens are never persisted by the app, never logged, and never placed in an error
message. The Google access token exists only as a local variable during the credential
exchange. `chrome.runtime.lastError` is read inside the OAuth callback because it is a
live getter. The OAuth `state` parameter is generated per attempt and verified before
the token is trusted.

The extension is Chrome-only for sign-in: the redirect URL Chromium gives an extension
(`https://<id>.chromiumapp.org/`) is what the flow relies on. There is no `oauth2`
manifest block because the flow uses `launchWebAuthFlow`, not `getAuthToken`.

## Structure

- `entrypoints/popup/` — compact toolbar surface.
- `entrypoints/sidepanel/` — full-height workspace beside the current tab.
- `entrypoints/background.ts` — the auth message router and the single session owner.
  Holds no prompt data.
- `services/google-signin.ts` — the one Google sign-in implementation.
- `services/auth-controller.ts` — owns the session state; verifies before publishing.
- `services/session-verification.ts` — `GET /v1/auth/me` client and response validation.
- `services/auth-state.ts` — the shared `AuthState` shape and all user-facing copy.
- `services/session.ts` — the UI's client for the worker (no Firebase import).
- `components/OptimizerWorkspace.tsx` — engine selection, then the session gate, then
  `OptimizerView`.
- `components/EngineToggle.tsx` — the cloud/offline switch.
- `components/SignInPanel.tsx` — sign-in and the per-failure copy.
- `hooks/useSession.ts`, `hooks/useOptimizer.ts` — session state and the request state
  machine, with distinct error kinds (unavailable / refused / failed).
- `lib/engine.ts` — which engine runs, and the exact disclosure text for each.
- `lib/engine-preference.ts` — the persisted engine choice, fully guarded.
- `lib/rules.ts` — the offline rule engine (protection, rewrite, verification, revert).
- `services/optimization.ts` — the HTTP `OptimizationService` and response validation.
- `services/local-optimization.ts` — the same contract backed by the rule engine.
- `lib/` — API origin, prompt limits and options, metric formatting.
- `test/` — Vitest setup, fixtures, and the limit-drift guard.

## Privacy

Prompts are held only in component state and the outgoing request. They are not written
to `chrome.storage`, IndexedDB, logs, or analytics.

In offline mode the prompt never leaves the device: no request is made, so there is no
destination and nothing to store. In cloud mode signing in happens before the editor is
shown, so no prompt text is ever held while a Google consent window is open.

The privacy line under the Optimize button is generated from `lib/engine.ts` rather than
written in the component, so the offline path cannot accidentally claim the prompt "is
sent to the service".

## Advertising

The extension shows at most one sponsored placement, in the side panel, and only when a
partner is configured for the build.

- **Labelled** — "Sponsored · <partner>" appears above the content, so it cannot be
  mistaken for PromptWise's own material.
- **Removable** — a dismiss button hides it and the choice is remembered.
- **No injection** — it is part of the extension's own UI. It never touches the page you
  are viewing.
- **No targeting** — the placement is static. Prompt text is never read, sent, or used to
  choose or fill an ad, and no ad script or tracking pixel is loaded.
- **No ad networks** — Chrome Web Store policy does not permit AdSense-style networks in
  extensions, so this is a direct sponsorship with a build-time link.

With `WXT_SPONSORSHIP_URL` unset, nothing renders at all.

## Testing

Mocked by default: no test contacts Firebase, Google or the AI provider. All eleven auth
scenarios run with a fake `chrome.identity`, a fake Firebase auth module, and a fake
`fetch`, including an assertion that no token appears in any error state.

The API contract is covered from both sides — `services/optimization.test.ts` validates
responses the client accepts, and `backend/tests/test_contract.py` asserts the API emits
exactly those fields.

What is **not** covered automatically: a real Google account signing in against a real
Firebase project and a live backend. That needs your own credentials — see
`.env.example`. Nothing in the test suite proves the Google Cloud and Firebase console
configuration is correct.
