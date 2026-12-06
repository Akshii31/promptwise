/**
 * The UI's view of the session.
 *
 * Both the popup and the side panel use this. It never touches Firebase or `chrome
 * .identity`: it asks the background worker for the state, triggers sign-in and
 * sign-out there, and listens for broadcasts. That is what keeps the two surfaces in
 * lockstep — there is only ever one session, owned in one place.
 *
 * `chrome.runtime.onMessage` does not receive a surface's own outgoing messages, so
 * after a sign-in/sign-out request this module applies the returned state directly
 * as well as listening for broadcasts from the other surface.
 */

import type { AuthMessage, AuthReply } from '@/entrypoints/background';
import type { AuthState } from '@/services/auth-state';

type RuntimeLike = {
  sendMessage?: (message: unknown) => Promise<unknown>;
  onMessage?: {
    addListener: (listener: (message: unknown) => void) => void;
    removeListener?: (listener: (message: unknown) => void) => void;
  };
};

const NOT_CONFIGURED: AuthState = {
  status: 'error',
  kind: 'not_configured',
  message:
    'Sign-in is not configured in this build. Add the Firebase values to extension/.env and rebuild.',
};

const BACKEND_UNAVAILABLE: AuthState = {
  status: 'error',
  kind: 'unknown',
  message: 'The PromptWise background service did not respond. Reopen the extension and try again.',
};

function runtime(): RuntimeLike | null {
  return (globalThis as { chrome?: { runtime?: RuntimeLike } }).chrome?.runtime ?? null;
}

/** Narrow an unknown reply to the documented shape. */
function toReply(value: unknown): AuthReply | null {
  if (!value || typeof value !== 'object') return null;
  const body = value as Record<string, unknown>;
  if (body.ok !== true) return null;
  if (!body.state || typeof body.state !== 'object') return null;
  return value as AuthReply;
}

async function send(message: AuthMessage): Promise<AuthReply> {
  const api = runtime();
  if (!api?.sendMessage) return { ok: true, state: BACKEND_UNAVAILABLE, configured: false };

  try {
    const reply = toReply(await api.sendMessage(message));
    if (!reply) return { ok: true, state: BACKEND_UNAVAILABLE, configured: false };
    return reply;
  } catch {
    // The worker was asleep, unloaded, or threw. Never surface the raw error.
    return { ok: true, state: BACKEND_UNAVAILABLE, configured: false };
  }
}

/** Read the current state from the worker. */
export async function readState(): Promise<AuthState> {
  const reply = await send({ type: 'promptwise.auth:get-state' });
  return reply.state;
}

/**
 * Read the state together with whether this build has Firebase configuration.
 *
 * A surface needs both: `configured: false` means cloud mode can never work, so the UI
 * goes straight to offline rather than showing a sign-in button that cannot succeed.
 */
export async function readInitial(): Promise<AuthReply> {
  return send({ type: 'promptwise.auth:get-state' });
}

export async function requestSignIn(): Promise<AuthState> {
  const reply = await send({ type: 'promptwise.auth:sign-in' });
  return reply.state;
}

export async function requestSignOut(): Promise<AuthState> {
  const reply = await send({ type: 'promptwise.auth:sign-out' });
  return reply.state;
}

/**
 * Ask the worker for a fresh ID token for the verified session.
 *
 * Returns null when the worker has no verified session, so a caller can treat that
 * exactly like a signed-out user. The token is used for one request and never stored.
 */
export async function requestToken(): Promise<string | null> {
  const api = runtime();
  if (!api?.sendMessage) return null;

  try {
    const value = await api.sendMessage({ type: 'promptwise.auth:get-token' });
    if (!value || typeof value !== 'object') return null;
    const body = value as Record<string, unknown>;
    if (body.ok !== true) return null;
    return typeof body.token === 'string' ? body.token : null;
  } catch {
    return null;
  }
}

/**
 * Listen for state changes broadcast by the worker. Returns an unsubscribe function.
 *
 * Returns a no-op when the runtime API is unavailable, so callers never have to guard.
 */
export function onStateChanged(listener: (state: AuthState) => void): () => void {
  const api = runtime();
  if (!api?.onMessage?.addListener) return () => {};

  const handler = (message: unknown) => {
    if (!message || typeof message !== 'object') return;
    const typed = message as { type?: unknown; state?: unknown };
    if (typed.type !== 'promptwise.auth:state-changed') return;
    if (!typed.state || typeof typed.state !== 'object') return;
    listener(typed.state as AuthState);
  };

  api.onMessage.addListener(handler);
  return () => {
    api.onMessage?.removeListener?.(handler);
  };
}

/** Exported for tests: the copy a misconfigured build shows. */
export { NOT_CONFIGURED };
