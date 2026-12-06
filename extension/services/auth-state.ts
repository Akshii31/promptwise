/**
 * The authentication state shared by the background worker and every UI surface.
 *
 * The service worker is the single owner of the real state; the popup and side panel
 * each hold a copy of this type and re-read it from the worker. Keeping the shape in
 * one module is what makes "both surfaces show the same thing" a structural property
 * rather than two components that happen to agree today.
 *
 * Two rules the shape enforces:
 *
 *  - `signed-in` is only reachable **after** the backend accepted the ID token. A
 *    locally valid Firebase user who has not been verified server-side is `error`,
 *    never `signed-in`, because the brief requires showing identity only once the
 *    backend has confirmed it.
 *  - Every failure is a named kind, so the UI can give distinct copy instead of one
 *    catch-all message. None of them ever carry a token or provider text.
 */

export type SessionUser = {
  uid: string;
  displayName: string | null;
  email: string | null;
  photoURL: string | null;
};

/** Distinct outcomes the UI must present differently. */
export type AuthErrorKind =
  | 'not_configured' // this build has no Firebase config
  | 'cancelled' // user closed the Google window
  | 'denied' // user declined consent
  | 'oauth_error' // Google returned an error
  | 'state_mismatch' // the OAuth response failed its state check
  | 'firebase_error' // Google credential could not be exchanged for a Firebase session
  | 'backend_unreachable' // /v1/auth/me could not be reached
  | 'backend_unauthorized' // /v1/auth/me returned 401
  | 'backend_unexpected' // /v1/auth/me returned something unrecognised
  | 'unknown';

export type AuthState =
  | { status: 'initializing' }
  | { status: 'signed-out' }
  | { status: 'signing-in' }
  /** Firebase has a user and the backend confirmed the token. */
  | {
      status: 'signed-in';
      user: SessionUser;
      /** uid echoed by `GET /v1/auth/me`, proving server verification. */
      verifiedUid: string;
    }
  | { status: 'error'; kind: AuthErrorKind; message: string };

/** User-safe copy per failure kind. Nothing here can contain a token or provider text. */
export const AUTH_ERROR_MESSAGES: Record<AuthErrorKind, string> = {
  not_configured:
    'Sign-in is not configured in this build. Add the Firebase values to extension/.env and rebuild.',
  cancelled: 'Sign-in was cancelled.',
  denied: 'Google sign-in permission was not granted.',
  oauth_error: 'Google could not complete the sign-in request.',
  state_mismatch: 'The sign-in response could not be verified. Please try again.',
  firebase_error: 'Your Google account could not be linked to PromptWise.',
  backend_unreachable:
    'Signed in with Google, but the PromptWise service could not be reached to confirm your session.',
  backend_unauthorized:
    'Signed in with Google, but the PromptWise service did not accept the session. Please try again.',
  backend_unexpected:
    'Signed in with Google, but the PromptWise service returned an unexpected response.',
  unknown: 'Sign-in failed. Please try again.',
};

/** Title per failure kind, so the UI heading is as specific as the body. */
export const AUTH_ERROR_TITLES: Record<AuthErrorKind, string> = {
  not_configured: 'Sign-in is not configured',
  cancelled: 'Sign-in cancelled',
  denied: 'Permission not granted',
  oauth_error: 'Google sign-in failed',
  state_mismatch: 'Sign-in could not be verified',
  firebase_error: 'Account could not be linked',
  backend_unreachable: 'Service unreachable',
  backend_unauthorized: 'Session not accepted',
  backend_unexpected: 'Unexpected response',
  unknown: 'Sign-in failed',
};

/**
 * True when pressing the same control again could plausibly work.
 *
 * Only a build with no Firebase configuration is hopeless: there is nothing to sign in
 * to, so the panel explains that instead of offering a button. Every other outcome is
 * worth another attempt — a closed window, a refused consent (the user may accept on the
 * second try), a transient link failure, or a backend that was briefly down.
 */
export function isRetryable(kind: AuthErrorKind): boolean {
  return kind !== 'not_configured';
}

/**
 * Whether this failure happened *after* Google sign-in succeeded, i.e. the problem is
 * server-side verification rather than the OAuth flow. The copy differs accordingly.
 */
export function isBackendFailure(kind: AuthErrorKind): boolean {
  return (
    kind === 'backend_unreachable' ||
    kind === 'backend_unauthorized' ||
    kind === 'backend_unexpected'
  );
}
