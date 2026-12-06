/**
 * Background service worker.
 *
 * The single owner of authentication. It builds the Firebase Auth instance, holds the
 * `AuthController`, and answers auth messages from the popup and side panel. Neither
 * UI context performs OAuth or talks to Firebase directly, so both always show the
 * same session.
 *
 * The message listener is deliberately synchronous and returns `true` whenever the
 * reply arrives later. Chrome closes the message channel as soon as a listener
 * returns a non-`true` value, which is why an `async` listener here would drop its
 * replies. Holding the channel open also keeps this worker alive for the duration of
 * a sign-in, which spans an OAuth window and a backend request.
 *
 * `get-token` is the one reply that carries a token, and only to the requesting
 * extension context for a single request. It is never persisted, never broadcast, and
 * only issued for a session the backend has already verified.
 */

import { getFirebaseAuth } from '../lib/firebase';
import { isFirebaseConfigured, loadFirebaseConfig } from '../lib/firebase-config';
import { AuthController } from '../services/auth-controller';
import { AuthError } from '../services/auth-error';
import type { AuthState } from '../services/auth-state';
import type { IdentityApi } from '../services/google-signin';

export type AuthMessage =
  | { type: 'promptwise.auth:get-state' }
  | { type: 'promptwise.auth:get-token' }
  | { type: 'promptwise.auth:sign-in' }
  | { type: 'promptwise.auth:sign-out' }
  | { type: 'promptwise.auth:state-changed'; state: AuthState };

/**
 * Reply to `get-token`. The token is an in-memory value handed to the calling extension
 * context for one request; it is never persisted, logged, or broadcast.
 */
export type TokenReply = { ok: true; token: string | null };

/** Reply shape for every auth request. `state` is the complete truth. */
export type AuthReply = {
  ok: true;
  state: AuthState;
  /** False when this build has no Firebase config, so the UI can explain why. */
  configured: boolean;
};

let controller: AuthController | null = null;

function identityApi(): IdentityApi | undefined {
  const api = chrome?.identity as unknown as IdentityApi | undefined;
  return api;
}

/** Build the controller once per worker lifetime. */
export function getController(): AuthController | null {
  if (controller) return controller;

  const config = loadFirebaseConfig();
  if (!isFirebaseConfigured(config)) {
    // No controller without configuration: there is nothing to sign in to, and
    // creating one would mean inventing credentials.
    return null;
  }

  const auth = getFirebaseAuth(config);
  controller = new AuthController({
    auth,
    config,
    identity: identityApi(),
    readLastError: () => chrome?.runtime?.lastError,
    getIdToken: async () => {
      const user = auth.currentUser;
      if (!user) return null;
      // Firebase refreshes an expired ID token here; the caller never sees the
      // refresh mechanics.
      return user.getIdToken();
    },
  });
  controller.initialize();
  return controller;
}

export function isConfigured(): boolean {
  return isFirebaseConfigured(loadFirebaseConfig());
}

function reply(state: AuthState): AuthReply {
  return { ok: true, state, configured: isConfigured() };
}

/**
 * Broadcast a state change to every open surface. Best effort: a surface that is not
 * open has nothing to update and will read the state when it opens.
 */
function broadcast(state: AuthState): void {
  try {
    void chrome.runtime.sendMessage({
      type: 'promptwise.auth:state-changed',
      state,
    } satisfies AuthMessage);
  } catch {
    // No receiver listening; the next open surface reads the current state.
  }
}

export function handleAuthMessage(
  message: unknown,
  _sender: unknown,
  sendResponse: (response?: unknown) => void,
): boolean {
  if (!message || typeof message !== 'object') return false;

  const type = (message as { type?: unknown }).type;
  if (typeof type !== 'string' || !type.startsWith('promptwise.auth:')) return false;

  switch (type) {
    case 'promptwise.auth:get-state': {
      const active = getController();
      if (!active) {
        sendResponse(
          reply({
            status: 'error',
            kind: 'not_configured',
            message:
              'Sign-in is not configured in this build. Add the Firebase values to extension/.env and rebuild.',
          }),
        );
        return false;
      }
      sendResponse(reply(active.getState()));
      return false;
    }

    case 'promptwise.auth:get-token': {
      const active = getController();
      // A token is only ever issued for a session the backend already accepted, so an
      // unverified Firebase user cannot reach the optimize endpoint.
      if (!active || active.getState().status !== 'signed-in') {
        sendResponse({ ok: true, token: null } satisfies TokenReply);
        return false;
      }
      active
        .getIdToken()
        .then((token) => sendResponse({ ok: true, token } satisfies TokenReply))
        .catch(() => sendResponse({ ok: true, token: null } satisfies TokenReply));
      return true;
    }

    case 'promptwise.auth:sign-in': {
      const active = getController();
      if (!active) {
        sendResponse(
          reply({
            status: 'error',
            kind: 'not_configured',
            message:
              'Sign-in is not configured in this build. Add the Firebase values to extension/.env and rebuild.',
          }),
        );
        return false;
      }

      // Keep the channel open: the reply arrives after an OAuth window and a
      // backend round trip.
      active
        .signIn()
        .then((state) => {
          broadcast(state);
          sendResponse(reply(state));
        })
        .catch(() => {
          // signIn() is designed not to throw; this is defensive.
          sendResponse(reply({ status: 'signed-out' }));
        });
      return true;
    }

    case 'promptwise.auth:sign-out': {
      const active = getController();
      if (!active) {
        sendResponse(reply({ status: 'signed-out' }));
        return false;
      }
      active
        .signOut()
        .then((state) => {
          broadcast(state);
          sendResponse(reply(state));
        })
        .catch(() => sendResponse(reply({ status: 'signed-out' })));
      return true;
    }

    default:
      return false;
  }
}

export default defineBackground(() => {
  chrome.runtime.onMessage.addListener(handleAuthMessage);

  // Warm the controller at startup so a restored session is verified before the
  // first surface asks for it.
  try {
    getController();
  } catch (error) {
    // A broken Firebase configuration must not take the worker down.
    if (!(error instanceof AuthError)) {
      // Swallow: the UI reports "sign-in unavailable" through get-state.
    }
  }
});
