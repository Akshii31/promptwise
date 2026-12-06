/**
 * The auth message router in the background worker.
 *
 * Two contracts are pinned here:
 *
 *  1. Chrome closes a message channel as soon as every listener returns a non-`true`
 *     value. The listener must therefore return exactly `true` for deferred replies
 *     (sign-in, sign-out, token) and `false` for immediate ones. The previous
 *     implementation was `async`, so it always returned a Promise, Chrome dropped the
 *     reply, and sign-in appeared to hang.
 *  2. A token is only issued for a session the backend already verified.
 *
 * `entrypoints/background.ts` touches `chrome` and `defineBackground` at module scope,
 * so both are stubbed before import. The real `AuthController` is replaced with a fake
 * so this file tests routing, not the sign-in flow (that has its own tests).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Handler = (
  message: unknown,
  sender: unknown,
  sendResponse: (response?: unknown) => void,
) => boolean;

const SIGNED_IN = {
  status: 'signed-in',
  user: { uid: 'u1', displayName: 'Sam', email: 'sam@example.com', photoURL: null },
  verifiedUid: 'u1',
} as const;

async function loadRouter(options: { configured: boolean }) {
  let registered: Handler | undefined;
  const sendMessage = vi.fn(async () => undefined);

  const g = globalThis as unknown as Record<string, unknown>;
  g.defineBackground = (fn: () => void) => fn();
  g.chrome = {
    runtime: {
      id: 'test-extension',
      getURL: (path: string) => `chrome-extension://test/${path}`,
      sendMessage,
      get lastError() {
        return undefined;
      },
      onMessage: {
        addListener: (fn: Handler) => {
          registered = fn;
        },
      },
    },
    identity: {},
  };

  vi.resetModules();
  vi.doMock('../lib/firebase-config', () => ({
    isFirebaseConfigured: () => options.configured,
    loadFirebaseConfig: () => ({}),
  }));
  vi.doMock('../lib/firebase', () => ({ getFirebaseAuth: () => ({}) }));
  vi.doMock('../services/auth-controller', () => ({
    AuthController: class {
      private current: Record<string, unknown> = { status: 'signed-out' };
      initialize() {}
      getState() {
        return this.current;
      }
      async getIdToken() {
        return this.current.status === 'signed-in' ? 'id-token-value' : null;
      }
      async signIn() {
        this.current = SIGNED_IN;
        return this.current;
      }
      async signOut() {
        this.current = { status: 'signed-out' };
        return this.current;
      }
    },
  }));

  await import('../entrypoints/background');
  if (!registered) throw new Error('background did not register a listener');

  return {
    handle: registered,
    sendMessage,
    /** Call and wait for the deferred reply, the way Chrome would. */
    call(message: unknown): Promise<unknown> {
      return new Promise((resolve) => {
        const keepOpen = registered!(message, {}, resolve);
        if (!keepOpen) resolve('channel-closed-immediately');
      });
    },
  };
}

beforeEach(() => {
  vi.resetModules();
});

describe('auth message router', () => {
  it('ignores unrelated messages', async () => {
    const { handle } = await loadRouter({ configured: true });

    expect(handle({ type: 'something.else' }, {}, () => {})).toBe(false);
    expect(handle(null, {}, () => {})).toBe(false);
    expect(handle('nope', {}, () => {})).toBe(false);
  });

  it('replies immediately to get-state', async () => {
    const { handle } = await loadRouter({ configured: true });
    const sendResponse = vi.fn();

    // A synchronous reply must return false, or Chrome waits for a second response.
    expect(handle({ type: 'promptwise.auth:get-state' }, {}, sendResponse)).toBe(false);
    expect(sendResponse).toHaveBeenCalledWith({
      ok: true,
      state: { status: 'signed-out' },
      configured: true,
    });
  });

  it('reports an unconfigured build without pretending to sign in', async () => {
    const { call } = await loadRouter({ configured: false });

    const reply = (await call({ type: 'promptwise.auth:sign-in' })) as {
      ok: boolean;
      state: { status: string; kind?: string };
      configured: boolean;
    };

    expect(reply.configured).toBe(false);
    expect(reply.state.status).toBe('error');
    expect(reply.state.kind).toBe('not_configured');
  });

  it('returns exactly true for sign-in and replies when it finishes', async () => {
    const { handle, call } = await loadRouter({ configured: true });

    let returned: boolean | undefined;
    const reply = new Promise<unknown>((resolve) => {
      returned = handle({ type: 'promptwise.auth:sign-in' }, {}, resolve);
    });

    expect(returned).toBe(true);
    await expect(reply).resolves.toEqual({
      ok: true,
      state: SIGNED_IN,
      configured: true,
    });
  });

  it('broadcasts the new state to every open surface after sign-in', async () => {
    const { call, sendMessage } = await loadRouter({ configured: true });

    await call({ type: 'promptwise.auth:sign-in' });

    expect(sendMessage).toHaveBeenCalledWith({
      type: 'promptwise.auth:state-changed',
      state: SIGNED_IN,
    });
  });

  it('refuses to hand out a token while signed out', async () => {
    const { call } = await loadRouter({ configured: true });

    await expect(call({ type: 'promptwise.auth:get-token' })).resolves.toEqual({
      ok: true,
      token: null,
    });
  });

  it('issues a token only after the session is verified', async () => {
    const { call } = await loadRouter({ configured: true });

    await call({ type: 'promptwise.auth:sign-in' });

    await expect(call({ type: 'promptwise.auth:get-token' })).resolves.toEqual({
      ok: true,
      token: 'id-token-value',
    });
  });

  it('clears the session on sign-out', async () => {
    const { call, sendMessage } = await loadRouter({ configured: true });
    await call({ type: 'promptwise.auth:sign-in' });

    await expect(call({ type: 'promptwise.auth:sign-out' })).resolves.toEqual({
      ok: true,
      state: { status: 'signed-out' },
      configured: true,
    });

    // The token stops being available as soon as sign-out completes.
    await expect(call({ type: 'promptwise.auth:get-token' })).resolves.toEqual({
      ok: true,
      token: null,
    });
    expect(sendMessage).toHaveBeenCalledWith({
      type: 'promptwise.auth:state-changed',
      state: { status: 'signed-out' },
    });
  });
});
