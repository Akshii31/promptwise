/**
 * Backend session verification against `GET /v1/auth/me`.
 *
 * This is the only place the extension talks to the auth endpoint. It confirms the
 * Firebase ID token is accepted server-side before the UI claims the user is
 * signed in — a token can be locally valid and still be rejected (wrong project,
 * revoked user, clock skew).
 *
 * The backend contract is exactly `{ authenticated: boolean, uid: string }`. The
 * response is validated field by field: a payload that does not match is an
 * `unexpected_response`, never a half-trusted success.
 *
 * The ID token is passed in by the caller and never stored here. It never appears in
 * an error message.
 */

import { apiUrl } from '@/lib/api';
import { AuthError } from './auth-error';

/** Why verification failed. Each has distinct copy in the UI. */
export type VerificationFailure =
  | 'no_token'
  | 'unauthorized'
  | 'unreachable'
  | 'unexpected_response';

const MESSAGES: Record<VerificationFailure, string> = {
  no_token: 'Your session could not be read. Please sign in again.',
  unauthorized: 'The server did not accept your session. Please sign in again.',
  unreachable: 'The PromptWise service could not be reached. Check your connection and try again.',
  unexpected_response: 'The PromptWise service returned an unexpected response.',
};

export class VerificationError extends Error {
  readonly kind: VerificationFailure;

  constructor(kind: VerificationFailure) {
    super(MESSAGES[kind]);
    this.name = 'VerificationError';
    this.kind = kind;
  }
}

export type VerifiedIdentity = {
  authenticated: true;
  /** The verified uid reported by the backend. */
  uid: string;
};

export const AUTH_ME_PATH = '/v1/auth/me';

type VerifyOptions = {
  /** Returns a fresh Firebase ID token, or null when signed out. */
  getIdToken: () => Promise<string | null>;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
};

const DEFAULT_TIMEOUT_MS = 10_000;

/** Validate the documented backend shape without trusting extra fields. */
export function parseAuthMe(payload: unknown): VerifiedIdentity {
  if (!payload || typeof payload !== 'object') {
    throw new VerificationError('unexpected_response');
  }

  const body = payload as Record<string, unknown>;
  if (body.authenticated !== true) {
    throw new VerificationError('unexpected_response');
  }
  if (typeof body.uid !== 'string' || body.uid.trim().length === 0) {
    throw new VerificationError('unexpected_response');
  }

  return { authenticated: true, uid: body.uid };
}

/**
 * Verify the current session with the backend.
 *
 * Distinguishes the four failure modes the UI must show differently: no token,
 * a rejected token (401), an unreachable service, and a malformed response.
 */
export async function verifySession({
  getIdToken,
  fetchImpl,
  timeoutMs = DEFAULT_TIMEOUT_MS,
}: VerifyOptions): Promise<VerifiedIdentity> {
  let token: string | null;
  try {
    token = await getIdToken();
  } catch {
    throw new VerificationError('no_token');
  }
  if (!token) {
    throw new VerificationError('no_token');
  }

  const doFetch = fetchImpl ?? globalThis.fetch;
  if (typeof doFetch !== 'function') {
    throw new VerificationError('unreachable');
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  let response: Response;
  try {
    response = await doFetch(apiUrl(AUTH_ME_PATH), {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}` },
      signal: controller.signal,
    });
  } catch {
    // Aborts and network failures land here. The token is not in this message.
    throw new VerificationError('unreachable');
  } finally {
    clearTimeout(timer);
  }

  if (response.status === 401) {
    throw new VerificationError('unauthorized');
  }
  if (!response.ok) {
    // 503 (Firebase down) and 5xx are "try again later", not "you are signed out".
    throw new VerificationError('unreachable');
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new VerificationError('unexpected_response');
  }

  return parseAuthMe(payload);
}

/** True when the error is an auth error worth showing verbatim. */
export function isVerificationError(error: unknown): error is VerificationError {
  return error instanceof VerificationError;
}

/** Re-exported so callers can distinguish an auth failure from a generic one. */
export { AuthError };
