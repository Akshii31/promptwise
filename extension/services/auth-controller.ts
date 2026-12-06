/**
 * The background worker's authentication controller.
 *
 * Single owner of the Firebase session and of the derived `AuthState`. Every UI
 * surface asks this module for the state rather than talking to Firebase itself, so
 * the popup and side panel cannot drift apart.
 *
 * Lifecycle:
 *
 *   1. `initialize()` wires Firebase's auth-state listener and re-verifies any
 *      restored session against `/v1/auth/me`.
 *   2. `signIn()` runs the Google flow, then verifies the new token.
 *   3. `signOut()` clears the Firebase session and resets the state.
 *
 * Verification is not optional: `signed-in` is only published after the backend
 * accepted the ID token, which is what the brief requires. If the backend is down
 * the state is a distinct `backend_unreachable` error, not a silent signed-in.
 *
 * Nothing here logs a token. Errors carry only the fixed, user-safe strings from
 * `auth-state.ts`.
 */

import type { Auth, User } from 'firebase/auth/web-extension';
import { onAuthStateChanged, signOut as firebaseSignOut } from 'firebase/auth/web-extension';
import type { AuthErrorKind, AuthState, SessionUser } from '@/services/auth-state';
import { AUTH_ERROR_MESSAGES } from '@/services/auth-state';
import { SignInError, signInWithGoogle } from '@/services/google-signin';
import { verifySession, VerificationError } from '@/services/session-verification';

export function toSessionUser(user: User): SessionUser {
  return {
    uid: user.uid,
    displayName: user.displayName,
    email: user.email,
    photoURL: user.photoURL,
  };
}

/** Map a verification failure to its UI kind. */
function verificationKind(error: unknown): AuthErrorKind {
  if (error instanceof VerificationError) {
    switch (error.kind) {
      case 'unauthorized':
        return 'backend_unauthorized';
      case 'unexpected_response':
        return 'backend_unexpected';
      case 'no_token':
        return 'backend_unauthorized';
      case 'unreachable':
      default:
        return 'backend_unreachable';
    }
  }
  return 'backend_unreachable';
}

/** Map a sign-in failure to its UI kind. */
function signInKind(error: unknown): AuthErrorKind {
  if (error instanceof SignInError) {
    switch (error.reason) {
      case 'not_configured':
        return 'not_configured';
      case 'cancelled':
        return 'cancelled';
      case 'denied':
        return 'denied';
      case 'state_mismatch':
        return 'state_mismatch';
      case 'oauth_error':
        return 'oauth_error';
      case 'firebase_error':
        return 'firebase_error';
      case 'unsupported':
      default:
        // "unsupported" is a build/browser limitation, not something to retry.
        return 'unknown';
    }
  }
  return 'unknown';
}

export function errorState(kind: AuthErrorKind): AuthState {
  return { status: 'error', kind, message: AUTH_ERROR_MESSAGES[kind] };
}

type ControllerDependencies = {
  auth: Auth;
  identity: Parameters<typeof signInWithGoogle>[0]['identity'];
  config: Parameters<typeof signInWithGoogle>[0]['config'];
  /** Reads `chrome.runtime.lastError` at call time. */
  readLastError?: () => { message?: string } | undefined;
  /** Returns a fresh ID token for the current user, or null. */
  getIdToken: () => Promise<string | null>;
  verify?: typeof verifySession;
};

export class AuthController {
  private current: AuthState = { status: 'initializing' };
  private readonly listeners = new Set<(state: AuthState) => void>();
  private unsubscribe: (() => void) | null = null;
  private inFlight: Promise<AuthState> | null = null;

  constructor(private readonly deps: ControllerDependencies) {}

  getState(): AuthState {
    return this.current;
  }

  /**
   * A fresh ID token for the signed-in user, or null.
   *
   * Only callable for a verified session: the worker refuses to hand out a token the
   * backend has not accepted. Firebase refreshes an expired token here, which is what
   * makes long-lived sessions keep working without a re-sign-in.
   */
  async getIdToken(): Promise<string | null> {
    if (this.current.status !== 'signed-in') return null;
    return this.deps.getIdToken();
  }

  /** Subscribe to state changes. Fires immediately with the current state. */
  subscribe(listener: (state: AuthState) => void): () => void {
    this.listeners.add(listener);
    listener(this.current);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private publish(state: AuthState): void {
    this.current = state;
    for (const listener of this.listeners) listener(state);
  }

  /**
   * Wire up Firebase restoration. Firebase reports the persisted user (if any) on
   * the first callback, so a reopened popup or panel reaches the same state without
   * signing in again.
   */
  initialize(): void {
    if (this.unsubscribe) return;

    this.unsubscribe = onAuthStateChanged(this.deps.auth, (user) => {
      // A sign-in is driving the state; let it finish rather than publishing a
      // transient signed-out in between.
      if (this.inFlight) return;

      if (!user) {
        this.publish({ status: 'signed-out' });
        return;
      }

      void this.verifyExisting(user);
    });
  }

  /** Confirm a restored Firebase user with the backend before calling it signed in. */
  private async verifyExisting(user: User): Promise<void> {
    const verify = this.deps.verify ?? verifySession;
    try {
      const verified = await verify({ getIdToken: this.deps.getIdToken });
      this.publish({
        status: 'signed-in',
        user: toSessionUser(user),
        verifiedUid: verified.uid,
      });
    } catch (error) {
      // A locally valid user the server does not accept must not appear signed in.
      const kind = verificationKind(error);
      this.publish({
        status: 'error',
        kind,
        message: AUTH_ERROR_MESSAGES[kind],
      });
    }
  }

  /**
   * Sign in. Returns the resulting state rather than throwing, so every caller gets
   * the same shaped answer.
   *
   * Concurrent calls share one in-flight promise: a double click in two contexts
   * cannot open two OAuth windows.
   */
  async signIn(): Promise<AuthState> {
    if (this.inFlight) return this.inFlight;

    this.publish({ status: 'signing-in' });

    this.inFlight = (async (): Promise<AuthState> => {
      try {
        const user = await signInWithGoogle({
          auth: this.deps.auth,
          config: this.deps.config,
          identity: this.deps.identity,
          readLastError: this.deps.readLastError,
        });

        // Google succeeded; now the backend must accept the token.
        const verify = this.deps.verify ?? verifySession;
        try {
          const verified = await verify({ getIdToken: this.deps.getIdToken });
          const state: AuthState = {
            status: 'signed-in',
            user: toSessionUser(user),
            verifiedUid: verified.uid,
          };
          this.publish(state);
          return state;
        } catch (error) {
          const kind = verificationKind(error);
          const state = errorState(kind);
          this.publish(state);
          return state;
        }
      } catch (error) {
        const kind = signInKind(error);
        const state = errorState(kind);
        this.publish(state);
        return state;
      } finally {
        this.inFlight = null;
      }
    })();

    return this.inFlight;
  }

  /** Clear the Firebase session and publish signed-out. */
  async signOut(): Promise<AuthState> {
    try {
      await firebaseSignOut(this.deps.auth);
    } catch {
      // Even if Firebase could not be reached, the UI must not claim a live session.
    }
    const state: AuthState = { status: 'signed-out' };
    this.publish(state);
    return state;
  }

  dispose(): void {
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.listeners.clear();
  }
}
