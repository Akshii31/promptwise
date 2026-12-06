# Manual verification — packaged Chrome build

This is the checklist to run by hand before shipping. It needs a real Firebase project,
a real OpenAI key and a running backend, so it cannot be automated here. Nothing in this
file has been executed end to end: the automated suites cover the logic, and these steps
cover the parts that need a live sign-in and a real provider.

Use the synthetic prompt below throughout. It is fake, contains a number, a constraint word,
a URL, inline code and a placeholder, so it exercises the protected-detail check without
using anything personal.

```
Deploy the api to https://api.example.com/v2 and set retries to 5.
You must never print the token `sk-live-abc`. Use {{ENV}} placeholders.
```

---

## 1. Machine prerequisites

- Chrome (stable) on the same machine that will run the backend.
- Python 3.12, and Node.js LTS for building the extension.
- A Google account that can create a Firebase project.
- An OpenAI API key with credit.

## 2. Backend `.env`

Copy `backend/.env.example` to `backend/.env` and fill these in. Everything else can keep
its default for a local check.

| Variable | Value to use | Why |
| --- | --- | --- |
| `OPENAI_API_KEY` | `sk-…` (your key) | Without it every request returns 503 |
| `FIREBASE_PROJECT_ID` | your Firebase project ID | Must match the extension's project |
| `FIREBASE_CREDENTIALS_FILE` | absolute path to the service-account JSON | Verifies ID tokens |
| `QUOTA_BACKEND` | `sqlite` | `memory` is not a real monthly cap |
| `QUOTA_MONTHLY_LIMIT` | `5` for this test | Small, so you can hit it deliberately |
| `QUOTA_GLOBAL_MONTHLY_LIMIT` | `10` for this test | Lets you see the separate global error |
| `CORS_ALLOWED_ORIGIN_REGEX` | `^chrome-extension://[a-p]{32}$` | Trusts the unpacked extension only |
| `PROMPTWISE_ENV` | `development` | Keeps `/docs` on |

Leave `QUOTA_GLOBAL_MONTHLY_LIMIT=0` in production unless you want a hard service-wide
ceiling; `0` means no global cap.

Start the API with `python -m app --reload` and confirm `http://127.0.0.1:8000/health`
returns OK and `/docs` loads.

**Do not commit `.env`.** It is git-ignored, and the OpenAI key and service-account file
must never enter the repository.

## 3. Google / Firebase console setup

1. **Firebase project** — create one, then add a **Web app** and copy its config values
   (`apiKey`, `authDomain`, `projectId`, `appId`).
2. **Firebase Authentication → Sign-in method** — enable **Google**.
3. **Authentication → Settings → Authorized domains** — `localhost` and
   `127.0.0.1` are present by default; add your production domain later if you host one.
4. **Google Cloud Console → APIs & Services → OAuth consent screen** — configure it
   (External, Testing is fine) and add your Google account as a test user.
5. **APIs & Services → Credentials → Create credentials → OAuth client ID** —
   application type **Chrome extension**. For the **Application ID**, enter the
   extension ID. Build once first (step 4) to learn the ID, then return here and set it.
   Copy the client ID; it is public.
6. **Service account** — Firebase → Project settings → Service accounts → *Generate new
   private key*. Save the JSON outside the repo and point `FIREBASE_CREDENTIALS_FILE`
   at it. This file **is** a secret.

The redirect URL the extension uses is `https://<extension-id>.chromiumapp.org/`, which
comes from Chrome's `identity.getRedirectURL()`. For an OAuth client of type *Chrome
extension*, Google derives the redirect from the extension ID, so no redirect URI needs
to be typed in by hand.

## 4. Extension `.env` and build

Copy `extension/.env.example` to `extension/.env`. Everything here is **public** and
compiled into the bundle — never put a secret in it.

| Variable | Value |
| --- | --- |
| `WXT_FIREBASE_API_KEY` | from the Web app config |
| `WXT_FIREBASE_AUTH_DOMAIN` | from the Web app config |
| `WXT_FIREBASE_PROJECT_ID` | same project ID as the backend |
| `WXT_FIREBASE_APP_ID` | from the Web app config |
| `WXT_GOOGLE_OAUTH_CLIENT_ID` | the *Chrome extension* client ID from step 3.5 |
| `WXT_API_BASE_URL` | `http://127.0.0.1:8000` |
| `WXT_EXTENSION_PUBLIC_KEY` | optional; pins the ID across rebuilds |

Build:

```
cd extension
npm ci
npm run build
```

Load `extension/.output/chrome-mv3` via `chrome://extensions` → Developer mode → **Load
unpacked**. Note the extension ID Chrome assigns and make sure it matches the OAuth
client's Application ID. If you set `WXT_EXTENSION_PUBLIC_KEY`, the ID stays fixed and
the client keeps working across rebuilds.

`WXT_API_BASE_URL` also becomes the single `host_permissions` entry, so the extension can
reach that origin and no other. A non-localhost value must be `https` or the build fails.

## 5. Checks to run

Work down the list and tick each one.

### Sign-in

- [ ] Open the popup, click **Sign in**, complete Google consent. The panel shows your
      account, and the side panel (opened from the popup) shows the same account.
- [ ] Sign out, reload the extension, sign in again — no duplicate OAuth window.
- [ ] Decline consent once: the heading is the consent-denied copy, not a generic error.
- [ ] Stop the backend and try to sign in: the failure says the service was unreachable,
      and the message contains no token text.

### Cloud optimization

- [ ] Sign in, paste the synthetic prompt, choose **Concise**, run it. A rewritten
      prompt comes back with a change summary.
- [ ] The URL, the `5`, the word `must`/`never`, the inline code and `{{ENV}}` all still
      appear in the output (or the fallback notice appears — see next section).
- [ ] Token figures show for ChatGPT and are labelled as estimates.

### Fallback path (task 3 and 4)

- [ ] Run the synthetic prompt aimed at **ChatGPT** until a rewrite would drop detail.
      When it does, the result is titled **Your original prompt**, a
      **No safe rewrite was found** notice appears, and the token row shows
      **Saved 0** — never a positive saving.
- [ ] The text in the copy panel is byte-identical to what you pasted.
- [ ] **Copy optimized prompt** copies that unchanged text.
- [ ] The same notice appears in the side panel.

### Token availability (task 5)

- [ ] Target **ChatGPT**: token counts are numbers, labelled *estimated*.
- [ ] Target **Claude**, **Gemini**, then **Generic**: all four token cells read
      **Unavailable**, with the note about there being no reliable counter for this
      target. No number is shown, and none is guessed.
- [ ] The offline engine behaves the same: switch to **Local** and repeat. ChatGPT shows
      estimates; the other three show Unavailable.

### Limits (tasks 1 and 2)

- [ ] Send requests until you pass `QUOTA_MONTHLY_LIMIT`. The heading is
      **Monthly allowance used**, the message says it resets next month, and there is
      **no Retry button**.
- [ ] With a second account, exhaust `QUOTA_GLOBAL_MONTHLY_LIMIT`. The heading is
      **Service capacity reached** — distinct from the monthly allowance message.
- [ ] Send many requests quickly to trip the burst limit. The heading is
      **Too many requests** and a Retry is offered.
- [ ] Check the backend log: request counts and durations only. **No prompt text**, and
      no line containing `sk-live-abc` or `api.example.com`.

### Failure handling

- [ ] Kill the backend mid-session and run a prompt: the panel says the service was
      unreachable, and no prompt text appears in the error.
- [ ] Restart the backend: retry succeeds without reloading the extension.

## 6. What these checks do not cover

- A published Chrome Web Store listing, and its review of the permissions
  (`storage`, `identity`, `sidePanel`) and the sponsored placement.
- Production hosting: HTTPS origin, a shared quota store, and multiple workers. The
  in-memory rate limiter is per process, so several workers multiply the effective rate.
- The live provider test (`PROMPTWISE_LIVE=1` plus an OpenAI key) was not run here.

If a check fails, the automated suites are the fastest way to narrow it down:
`python -m pytest` in `backend/`, and `npm test` plus `npm run build` in `extension/`.
