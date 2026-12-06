/**
 * The one and only Google sign-in implementation.
 *
 * Runs entirely inside the background service worker, so both the popup and the
 * side panel share a single Firebase session and a single OAuth flow. Neither UI
 * context ever performs OAuth or holds an access token.
 *
 * Why the service worker owns this:
 *
 *  - The popup is destroyed the moment it loses focus, which would abort an OAuth
 *    window opened from it. The side panel survives, but then the popup and panel
 *    would each need their own flow.
 *  - Firebase Auth does not propagate a sign-in between extension contexts through
 *    IndexedDB (there are no cross-context storage events for it). One owner that
 *    answers every context is simpler and correct.
 *  - The worker stays alive while a message port is open, so an in-flight sign-in
 *    keeps its own reply channel alive for the duration.
 *
 * The flow is Chrome-managed OAuth: `chrome.identity.launchWebAuthFlow` handles the
 * consent window and intercepts the redirect, and only the resulting Google access
 * token is exchanged for a Firebase credential via `signInWithCredential`. No
 * custom OAuth server, no `signInWithPopup` (which MV3 service workers cannot use).
 *
 * Token handling: the Google access token and the Firebase ID token exist only as
 * local variables here and in the caller. They are never persisted by this module,
 * never logged, and never put in an error message.
 */

import { GoogleAuthProvider, signInWithCredential } from 'firebase/auth/web-extension';
import type { Auth, User } from 'firebase/auth/web-extension';
import type { FirebaseExtensionConfig } from '@/lib/firebase-config';

/**
 * Why a sign-in did not complete. Each maps to distinct, user-safe copy, so the UI
 * can say what happened without exposing provider internals.
 */
export type SignInFailureReason =
  | 'not_configured'
  | 'unsupported'
  | 'cancelled'
  | 'denied'
  | 'oauth_error'
  | 'state_mismatch'
  | 'firebase_error';

const SAFE_MESSAGES: Record<SignInFailureReason, string> = {
  not_configured:
    'Sign-in is not configured in this build. Add the Firebase values to extension/.env and rebuild.',
  unsupported: 'This browser cannot open the Google sign-in page.',
  cancelled: 'Sign-in was cancelled.',
  denied: 'Google sign-in permission was not granted.',
  oauth_error: 'Google could not complete the sign-in request.',
  state_mismatch: 'The sign-in response could not be verified. Please try again.',
  firebase_error: 'Your Google account could not be linked to PromptWise.',
};

export class SignInError extends Error {
  readonly reason: SignInFailureReason;

  constructor(reason: SignInFailureReason) {
    // The message is always one of the fixed strings above: no provider text, no
    // token material, and no Google error code reaches the UI.
    super(SAFE_MESSAGES[reason]);
    this.name = 'SignInError';
    this.reason = reason;
  }
}

/** The minimal slice of `chrome.identity` this module needs, for testability. */
export type IdentityApi = {
  launchWebAuthFlow(
    options: { url: string; interactive?: boolean },
    callback: (responseUrl: string | undefined | null) => void,
  ): void;
  getRedirectURL(): string;
};

export type SignInDependencies = {
  auth: Auth;
  config: FirebaseExtensionConfig;
  identity: IdentityApi | undefined;
  /**
   * Reads `chrome.runtime.lastError` at call time. It is a live getter, so it must be
   * read inside the callback rather than captured earlier.
   */
  readLastError?: () => { message?: string } | undefined;
  /** Injected so a test can pin the `state` value. */
  createState?: () => string;
};

/**
 * Build the Google OAuth URL.
 *
 * `response_type=token` (the implicit flow) is what `launchWebAuthFlow` supports:
 * Chrome intercepts the redirect to `https://<extension-id>.chromiumapp.org/` and
 * hands the fragment back to us. Only `openid email profile` is requested, which is
 * the minimum needed to identify the account.
 */
export function buildAuthUrl(
  clientId: string,
  redirectUri: string,
  state: string,
): string {
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'token',
    scope: 'openid email profile',
    // Always let the user choose, so "sign in with another account" works.
    prompt: 'select_account',
    include_granted_scopes: 'true',
    state,
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
}

/** Parse the fragment Chrome returns, mapping Google's errors to typed failures. */
export function parseRedirect(
  responseUrl: string,
  expectedState: string,
): string {
  let params: URLSearchParams;
  try {
    params = new URLSearchParams(responseUrl.split('#')[1] ?? '');
  } catch {
    throw new SignInError('oauth_error');
  }

  if (params.get('error')) {
    // `access_denied` means the user declined consent, which is not a failure of
    // the app and deserves its own copy.
    throw new SignInError(
      params.get('error') === 'access_denied' ? 'denied' : 'oauth_error',
    );
  }

  // Verify state before trusting anything else in the response.
  if (params.get('state') !== expectedState) {
    throw new SignInError('state_mismatch');
  }

  const accessToken = params.get('access_token');
  if (!accessToken) {
    throw new SignInError('oauth_error');
  }
  return accessToken;
}

/**
 * Run the full sign-in and return the signed-in Firebase user.
 *
 * Throws `SignInError` for every expected outcome; anything else propagates so the
 * caller can report a generic failure rather than inventing a cause.
 */
export async function signInWithGoogle({
  auth,
  config,
  identity,
  readLastError = () => undefined,
  createState = () => crypto.randomUUID(),
}: SignInDependencies): Promise<User> {
  if (!config.googleOAuthClientId) {
    throw new SignInError('not_configured');
  }
  if (!identity?.launchWebAuthFlow || !identity.getRedirectURL) {
    throw new SignInError('unsupported');
  }

  const state = createState();
  const redirectUri = identity.getRedirectURL();
  const url = buildAuthUrl(config.googleOAuthClientId, redirectUri, state);

  const responseUrl = await new Promise<string>((resolve, reject) => {
    identity.launchWebAuthFlow({ url, interactive: true }, (response) => {
      // A populated lastError means Chrome itself refused; an empty response
      // without an error means the user closed the window.
      if (readLastError()) {
        reject(new SignInError('oauth_error'));
        return;
      }
      if (!response) {
        reject(new SignInError('cancelled'));
        return;
      }
      resolve(response);
    });
  });

  const accessToken = parseRedirect(responseUrl, state);

  try {
    const credential = GoogleAuthProvider.credential(null, accessToken);
    const result = await signInWithCredential(auth, credential);
    return result.user;
  } catch {
    // Never surface the SDK's exception: it can contain the credential.
    throw new SignInError('firebase_error');
  }
}
