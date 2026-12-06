/**
 * The one Google sign-in implementation.
 *
 * Every branch here maps to a distinct, user-safe outcome, and none of them may leak a
 * token or a provider exception. `chrome.identity` and `firebase/auth/web-extension` are
 * both faked, so this tests the flow's logic rather than Chrome or Google.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const FAKE_USER = {
  uid: 'u1',
  displayName: 'Sam',
  email: 'sam@example.com',
  photoURL: null,
};

const mocks = vi.hoisted(() => ({
  signInWithCredential: vi.fn(),
  credential: vi.fn(),
}));

vi.mock('firebase/auth/web-extension', () => ({
  GoogleAuthProvider: {
    credential: (provider: unknown, token: string) => mocks.credential(provider, token),
  },
  signInWithCredential: (auth: unknown, cred: unknown) => mocks.signInWithCredential(auth, cred),
}));

const { buildAuthUrl, parseRedirect, signInWithGoogle, SignInError } = await import(
  '@/services/google-signin'
);

const CONFIG = {
  apiKey: 'key',
  authDomain: 'test.firebaseapp.com',
  projectId: 'test',
  appId: 'app',
  googleOAuthClientId: 'client-123.apps.googleusercontent.com',
};

const REDIRECT = 'https://abcdefghijklmnop.chromiumapp.org/';

/**
 * A fake `chrome.identity` that echoes the `state` it was given, so the test does not
 * have to predict a random UUID.
 */
function fakeIdentity(
  overrides: {
    response?: (authUrl: URL) => string | undefined | null;
  } = {},
) {
  return {
    getRedirectURL: () => REDIRECT,
    launchWebAuthFlow: vi.fn(
      (
        options: { url: string; interactive?: boolean },
        callback: (url: string | undefined | null) => void,
      ) => {
        const authUrl = new URL(options.url);
        if (overrides.response) {
          callback(overrides.response(authUrl));
          return;
        }
        const state = authUrl.searchParams.get('state') ?? '';
        callback(`${REDIRECT}#access_token=google-access-token&state=${state}&token_type=Bearer`);
      },
    ),
  };
}

beforeEach(() => {
  mocks.credential.mockReset();
  mocks.credential.mockImplementation((_provider: unknown, token: string) => ({ token }));
  mocks.signInWithCredential.mockReset();
  mocks.signInWithCredential.mockResolvedValue({ user: FAKE_USER });
});

describe('buildAuthUrl', () => {
  it('requests the minimum scopes and a state value', () => {
    const url = new URL(buildAuthUrl('client-1', REDIRECT, 'state-1'));

    expect(url.origin + url.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(url.searchParams.get('client_id')).toBe('client-1');
    expect(url.searchParams.get('redirect_uri')).toBe(REDIRECT);
    expect(url.searchParams.get('response_type')).toBe('token');
    expect(url.searchParams.get('scope')).toBe('openid email profile');
    expect(url.searchParams.get('state')).toBe('state-1');
    // The account picker must appear so "use another account" is reachable.
    expect(url.searchParams.get('prompt')).toBe('select_account');
  });
});

describe('parseRedirect', () => {
  it('accepts a matching state and returns the access token', () => {
    expect(parseRedirect(`${REDIRECT}#access_token=abc&state=s1`, 's1')).toBe('abc');
  });

  it('rejects a response whose state does not match', () => {
    try {
      parseRedirect(`${REDIRECT}#access_token=abc&state=other`, 's1');
      throw new Error('expected a failure');
    } catch (error) {
      // A mismatched response is a CSRF-shaped failure, never a silent success.
      expect(error).toBeInstanceOf(SignInError);
      expect((error as InstanceType<typeof SignInError>).reason).toBe('state_mismatch');
    }
  });

  it('treats a missing state as a mismatch rather than trusting the token', () => {
    expect(() => parseRedirect(`${REDIRECT}#access_token=abc`, 's1')).toThrow(SignInError);
  });

  it('distinguishes denied consent from other OAuth errors', () => {
    const reasons: string[] = [];
    for (const code of ['access_denied', 'server_error']) {
      try {
        parseRedirect(`${REDIRECT}#error=${code}&state=s1`, 's1');
      } catch (error) {
        reasons.push((error as InstanceType<typeof SignInError>).reason);
      }
    }
    expect(reasons).toEqual(['denied', 'oauth_error']);
  });

  it('fails when no access token is present', () => {
    expect(() => parseRedirect(`${REDIRECT}#state=s1`, 's1')).toThrow(SignInError);
  });
});

describe('signInWithGoogle', () => {
  it('completes the flow and returns the Firebase user', async () => {
    const identity = fakeIdentity();

    const user = await signInWithGoogle({ auth: {} as never, config: CONFIG, identity });

    expect(user).toEqual(FAKE_USER);
    // The credential is built from the access token, not a provider popup.
    expect(mocks.credential).toHaveBeenCalledWith(null, 'google-access-token');
    expect(mocks.signInWithCredential).toHaveBeenCalledOnce();
    expect(identity.launchWebAuthFlow).toHaveBeenCalledWith(
      expect.objectContaining({ interactive: true }),
      expect.any(Function),
    );
  });

  it('reports cancellation when the window closes with no response', async () => {
    const identity = fakeIdentity({ response: () => undefined });

    await expect(
      signInWithGoogle({ auth: {} as never, config: CONFIG, identity }),
    ).rejects.toMatchObject({ reason: 'cancelled' });
    expect(mocks.signInWithCredential).not.toHaveBeenCalled();
  });

  it('reports an OAuth failure when Chrome sets lastError', async () => {
    const identity = fakeIdentity();

    await expect(
      signInWithGoogle({
        auth: {} as never,
        config: CONFIG,
        identity,
        readLastError: () => ({ message: 'Authorization page could not be loaded.' }),
      }),
    ).rejects.toMatchObject({ reason: 'oauth_error' });
    expect(mocks.signInWithCredential).not.toHaveBeenCalled();
  });

  it('reports a credential-exchange failure without leaking the SDK error', async () => {
    mocks.signInWithCredential.mockRejectedValue(
      new Error('auth/invalid-credential: token google-access-token rejected'),
    );

    const identity = fakeIdentity();

    try {
      await signInWithGoogle({ auth: {} as never, config: CONFIG, identity });
      throw new Error('expected a failure');
    } catch (error) {
      expect((error as InstanceType<typeof SignInError>).reason).toBe('firebase_error');
      expect((error as Error).message).not.toContain('google-access-token');
      expect((error as Error).message).not.toContain('invalid-credential');
    }
  });

  it('refuses to start with no OAuth client id', async () => {
    const identity = fakeIdentity();

    await expect(
      signInWithGoogle({
        auth: {} as never,
        config: { ...CONFIG, googleOAuthClientId: '' },
        identity,
      }),
    ).rejects.toMatchObject({ reason: 'not_configured' });
    expect(identity.launchWebAuthFlow).not.toHaveBeenCalled();
  });

  it('refuses to start when the browser has no identity API', async () => {
    await expect(
      signInWithGoogle({ auth: {} as never, config: CONFIG, identity: undefined }),
    ).rejects.toMatchObject({ reason: 'unsupported' });
  });

  it('never puts the access token in an error message', async () => {
    const identity = fakeIdentity({ response: () => `${REDIRECT}#access_token=SECRET` });

    try {
      await signInWithGoogle({ auth: {} as never, config: CONFIG, identity });
      throw new Error('expected a state mismatch');
    } catch (error) {
      expect((error as Error).message).not.toContain('SECRET');
    }
  });
});
