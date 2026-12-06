/**
 * The UI's session client and the hook that mirrors it.
 *
 * The important property is that the popup and the side panel are two views of one
 * session: both read from the worker and both receive its broadcasts, so they cannot
 * disagree. These tests drive two hook instances against one fake worker to prove it.
 */
import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useSession } from '@/hooks/useSession';
import type { AuthState } from '@/services/auth-state';
import { onStateChanged, readInitial, requestSignIn, requestSignOut, requestToken } from '@/services/session';

const SIGNED_IN: AuthState = {
  status: 'signed-in',
  user: { uid: 'u1', displayName: 'Sam', email: 'sam@example.com', photoURL: null },
  verifiedUid: 'u1',
};

type Listener = (message: unknown) => void;

/** A fake worker: one shared state, broadcasts to every subscribed surface. */
function fakeWorker(initial: AuthState = { status: 'signed-out' }, configured = true) {
  let state = initial;
  const listeners = new Set<Listener>();

  const sendMessage = vi.fn(async (message: { type: string }) => {
    switch (message.type) {
      case 'promptwise.auth:get-state':
        return { ok: true, state, configured };
      case 'promptwise.auth:sign-in':
        state = SIGNED_IN;
        broadcast(state);
        return { ok: true, state, configured };
      case 'promptwise.auth:sign-out':
        state = { status: 'signed-out' };
        broadcast(state);
        return { ok: true, state, configured };
      case 'promptwise.auth:get-token':
        return { ok: true, token: state.status === 'signed-in' ? 'id-token' : null };
      default:
        return undefined;
    }
  });

  function broadcast(next: AuthState) {
    for (const listener of listeners) {
      listener({ type: 'promptwise.auth:state-changed', state: next });
    }
  }

  const g = globalThis as unknown as { chrome?: unknown };
  g.chrome = {
    runtime: {
      sendMessage,
      onMessage: {
        addListener: (listener: Listener) => listeners.add(listener),
        removeListener: (listener: Listener) => listeners.delete(listener),
      },
    },
  };

  return {
    sendMessage,
    setState(next: AuthState) {
      state = next;
      broadcast(next);
    },
  };
}

beforeEach(() => {
  delete (globalThis as unknown as { chrome?: unknown }).chrome;
});

describe('session client', () => {
  it('reads the state and the configured flag from the worker', async () => {
    fakeWorker(SIGNED_IN, false);
    await expect(readInitial()).resolves.toEqual({ ok: true, state: SIGNED_IN, configured: false });
  });

  it('reports a safe error when the runtime API is missing', async () => {
    await expect(readInitial()).resolves.toMatchObject({
      ok: true,
      state: { status: 'error' },
      configured: false,
    });
  });

  it('reports a safe error when the worker throws', async () => {
    const g = globalThis as unknown as { chrome?: unknown };
    g.chrome = { runtime: { sendMessage: vi.fn(async () => Promise.reject(new Error('no receiver'))) } };

    const reply = await readInitial();
    expect(reply.state.status).toBe('error');
    expect(JSON.stringify(reply)).not.toContain('no receiver');
  });

  it('requests sign-in and sign-out through the worker', async () => {
    const worker = fakeWorker();

    await expect(requestSignIn()).resolves.toEqual(SIGNED_IN);
    await expect(requestSignOut()).resolves.toEqual({ status: 'signed-out' });
    expect(worker.sendMessage).toHaveBeenCalledTimes(2);
  });

  it('returns a token only for a verified session', async () => {
    const worker = fakeWorker();
    await expect(requestToken()).resolves.toBeNull();

    worker.setState(SIGNED_IN);
    await expect(requestToken()).resolves.toBe('id-token');
  });

  it('passes broadcasts through and unsubscribes cleanly', () => {
    const worker = fakeWorker();
    const seen: AuthState[] = [];
    const unsubscribe = onStateChanged((state) => seen.push(state));

    worker.setState(SIGNED_IN);
    unsubscribe();
    worker.setState({ status: 'signed-out' });

    expect(seen).toEqual([SIGNED_IN]);
  });
});

describe('useSession', () => {
  it('restores an existing session on mount', async () => {
    fakeWorker(SIGNED_IN);

    const { result } = renderHook(() => useSession());

    await waitFor(() => expect(result.current.state.status).toBe('signed-in'));
    expect(result.current.configured).toBe(true);
  });

  it('keeps the popup and side panel on the same user', async () => {
    fakeWorker();
    // Two hook instances are the two surfaces.
    const popup = renderHook(() => useSession());
    const panel = renderHook(() => useSession());

    await waitFor(() => expect(popup.result.current.state.status).toBe('signed-out'));

    // Sign in from the popup only.
    await act(async () => {
      await popup.result.current.signIn();
    });

    // The side panel must reflect it without being the one that triggered it.
    await waitFor(() => expect(panel.result.current.state.status).toBe('signed-in'));
    expect(panel.result.current.state).toEqual(popup.result.current.state);
  });

  it('signs both surfaces out together', async () => {
    fakeWorker(SIGNED_IN);
    const popup = renderHook(() => useSession());
    const panel = renderHook(() => useSession());
    await waitFor(() => expect(popup.result.current.state.status).toBe('signed-in'));

    await act(async () => {
      await panel.result.current.signOut();
    });

    await waitFor(() => expect(popup.result.current.state.status).toBe('signed-out'));
  });

  it('ignores a second click while a sign-in is in flight', async () => {
    const worker = fakeWorker();
    const { result } = renderHook(() => useSession());
    await waitFor(() => expect(result.current.configured).toBe(true));

    let release: (() => void) | undefined;
    const first = new Promise<void>((resolve) => {
      release = resolve;
    });
    // Make the worker slow so the second click lands mid-flight.
    worker.sendMessage.mockImplementationOnce(async () => {
      await first;
      return { ok: true, state: SIGNED_IN, configured: true };
    });

    let signInCalls = 0;
    await act(async () => {
      const a = result.current.signIn();
      signInCalls += 1;
      const b = result.current.signIn();
      signInCalls += 1;
      release?.();
      await Promise.all([a, b]);
    });

    expect(signInCalls).toBe(2);
    expect(worker.sendMessage.mock.calls.filter(([m]) => (m as { type: string }).type === 'promptwise.auth:sign-in')).toHaveLength(1);
  });
});
