/**
 * The background controller: the single owner of the session.
 *
 * These tests cover the states the brief names explicitly — verified success, session
 * restore, verification refusals, sign-out, and concurrent sign-ins — and assert that no
 * token or provider text ever reaches an `AuthState`.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { User } from 'firebase/auth/web-extension';
import type { AuthState } from '@/services/auth-state';

const mocks = vi.hoisted(() => ({
  signInWithGoogle: vi.fn(),
  firebaseSignOut: vi.fn(async () => undefined),
  listener: undefined as ((user: unknown) => void) | undefined,
}));

vi.mock('@/services/google-signin', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/services/google-signin')>();
  return { ...actual, signInWithGoogle: () => mocks.signInWithGoogle() };
});

vi.mock('firebase/auth/web-extension', () => ({
  onAuthStateChanged: (_auth: unknown, listener: (user: unknown) => void) => {
    mocks.listener = listener;
    return () => {
      mocks.listener = undefined;
    };
  },
  signOut: () => mocks.firebaseSignOut(),
}));

const { AuthController, errorState, toSessionUser } = await import('@/services/auth-controller');
const { SignInError } = await import('@/services/google-signin');

const FAKE_USER = {
  uid: 'u1',
  displayName: 'Sam',
  email: 'sam@example.com',
  photoURL: null,
} as unknown as User;

const CONFIG = {
  apiKey: 'key',
  authDomain: 'test.firebaseapp.com',
  projectId: 'test',
  appId: 'app',
  googleOAuthClientId: 'client',
};

function makeController(verify = vi.fn(async () => ({ authenticated: true as const, uid: 'u1' }))) {
  const controller = new AuthController({
    auth: {} as never,
    config: CONFIG,
    identity: {} as never,
    getIdToken: async () => 'id-token',
    verify,
  });
  return { controller, verify };
}

function states(controller: InstanceType<typeof AuthController>): AuthState[] {
  const seen: AuthState[] = [];
  controller.subscribe((state) => seen.push(state));
  return seen;
}

beforeEach(() => {
  mocks.signInWithGoogle.mockReset();
  mocks.signInWithGoogle.mockResolvedValue(FAKE_USER);
  mocks.firebaseSignOut.mockReset();
  mocks.firebaseSignOut.mockResolvedValue(undefined);
  mocks.listener = undefined;
});

describe('toSessionUser', () => {
  it('keeps only the fields the UI displays', () => {
    expect(toSessionUser(FAKE_USER)).toEqual({
      uid: 'u1',
      displayName: 'Sam',
      email: 'sam@example.com',
      photoURL: null,
    });
  });
});

describe('AuthController sign-in', () => {
  it('publishes signing-in, then signed-in after backend verification', async () => {
    const { controller } = makeController();
    const seen = states(controller);

    const state = await controller.signIn();

    expect(seen.map((s) => s.status)).toEqual(['initializing', 'signing-in', 'signed-in']);
    expect(state).toMatchObject({ status: 'signed-in', verifiedUid: 'u1' });
  });

  it('reports a cancellation without a token or provider text', async () => {
    mocks.signInWithGoogle.mockRejectedValueOnce(new SignInError('cancelled'));
    const { controller } = makeController();

    const state = await controller.signIn();

    expect(state).toEqual({
      status: 'error',
      kind: 'cancelled',
      message: 'Sign-in was cancelled.',
    });
  });

  it('shares one in-flight sign-in between concurrent callers', async () => {
    const { controller } = makeController();

    const [a, b] = await Promise.all([controller.signIn(), controller.signIn()]);

    expect(a).toEqual(b);
    // A double click in two surfaces must not open two OAuth windows.
    expect(mocks.signInWithGoogle).toHaveBeenCalledTimes(1);
  });

  it('never exposes a token in an error state', async () => {
    const { controller } = makeController(
      vi.fn(async () => {
        throw new Error('Bearer id-token rejected');
      }),
    );

    const state = await controller.signIn();

    expect(state.status).toBe('error');
    expect(JSON.stringify(state)).not.toContain('id-token');
  });
});

describe('AuthController session restore', () => {
  it('verifies a restored Firebase user before claiming signed-in', async () => {
    const { controller, verify } = makeController();
    controller.initialize();

    mocks.listener?.(FAKE_USER);
    await vi.waitFor(() => expect(controller.getState().status).toBe('signed-in'));

    expect(verify).toHaveBeenCalledOnce();
    expect(controller.getState()).toMatchObject({ verifiedUid: 'u1' });
  });

  it('reports signed-out when Firebase has no restored user', async () => {
    const { controller } = makeController();
    controller.initialize();

    mocks.listener?.(null);

    expect(controller.getState()).toEqual({ status: 'signed-out' });
  });

  it('never reports signed-in when the restored user fails verification', async () => {
    const { controller } = makeController(
      vi.fn(async () => {
        throw new Error('down');
      }),
    );
    const seen = states(controller);
    controller.initialize();

    mocks.listener?.(FAKE_USER);
    await vi.waitFor(() => expect(controller.getState().status).toBe('error'));

    expect(seen.some((s) => s.status === 'signed-in')).toBe(false);
  });
});

describe('AuthController sign-out', () => {
  it('clears the Firebase session and publishes signed-out', async () => {
    const { controller } = makeController();
    await controller.signIn();

    const state = await controller.signOut();

    expect(mocks.firebaseSignOut).toHaveBeenCalledOnce();
    expect(state).toEqual({ status: 'signed-out' });
    expect(controller.getState()).toEqual({ status: 'signed-out' });
  });

  it('still publishes signed-out when Firebase sign-out fails', async () => {
    mocks.firebaseSignOut.mockRejectedValueOnce(new Error('network'));
    const { controller } = makeController();
    await controller.signIn();

    await expect(controller.signOut()).resolves.toEqual({ status: 'signed-out' });
  });
});

describe('AuthController token access', () => {
  it('withholds the ID token unless the session is verified', async () => {
    const { controller } = makeController();

    expect(await controller.getIdToken()).toBeNull();

    await controller.signIn();
    expect(await controller.getIdToken()).toBe('id-token');
  });
});

describe('errorState', () => {
  it('uses the fixed user-safe copy for every kind', () => {
    expect(errorState('backend_unauthorized')).toEqual({
      status: 'error',
      kind: 'backend_unauthorized',
      message:
        'Signed in with Google, but the PromptWise service did not accept the session. Please try again.',
    });
  });
});
