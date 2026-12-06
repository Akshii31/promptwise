/**
 * The auth gate in front of the optimizer.
 *
 * The real `useSession` is replaced with a stub so these tests do not touch Firebase
 * or the background worker. What matters here is that no prompt can be typed, sent, or
 * retained before the user is signed in, and that each failure state gets its own copy.
 */
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { OptimizerWorkspace } from '@/components/OptimizerWorkspace';
import type { UseSession } from '@/hooks/useSession';
import type { AuthState } from '@/services/auth-state';

const useSessionMock = vi.fn<() => UseSession>();

vi.mock('@/hooks/useSession', () => ({
  useSession: () => useSessionMock(),
}));

function session(overrides: Partial<UseSession> = {}): UseSession {
  return {
    state: { status: 'signed-out' },
    configured: true,
    isWorking: false,
    signIn: vi.fn(async () => ({ status: 'signed-out' } as AuthState)),
    signOut: vi.fn(async () => ({ status: 'signed-out' } as AuthState)),
    ...overrides,
  };
}

const signedIn: AuthState = {
  status: 'signed-in',
  user: { uid: 'u1', displayName: 'Sam', email: 'sam@example.com', photoURL: null },
  verifiedUid: 'u1',
};

beforeEach(() => {
  useSessionMock.mockReset();
  // The engine preference is persisted, so each test must start from a clean default.
  globalThis.localStorage?.clear();
});

describe('OptimizerWorkspace auth gate', () => {
  it('asks a signed-out user to sign in and shows no editor', () => {
    useSessionMock.mockReturnValue(session());

    render(<OptimizerWorkspace />);

    expect(
      screen.getByRole('heading', { name: /sign in to start optimizing/i }),
    ).toBeInTheDocument();
    expect(screen.queryByLabelText('Your prompt')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Optimize prompt' })).not.toBeInTheDocument();
  });

  it('explains an unconfigured build instead of offering a dead button', () => {
    useSessionMock.mockReturnValue(session({ configured: false }));

    render(<OptimizerWorkspace />);

    // An unconfigured build cannot authenticate, so it goes straight to the offline
    // engine rather than showing a sign-in button that cannot work.
    expect(screen.queryByRole('button', { name: /continue with google/i })).not.toBeInTheDocument();
    expect(screen.getByLabelText('Your prompt')).toBeInTheDocument();
    expect(screen.getByText(/never leaves this device/i)).toBeInTheDocument();
  });

  it('offers offline mode instead of dead-ending a signed-out user', async () => {
    useSessionMock.mockReturnValue(session());

    render(<OptimizerWorkspace />);
    await userEvent.click(screen.getByRole('button', { name: /use offline mode instead/i }));

    expect(await screen.findByLabelText('Your prompt')).toBeInTheDocument();
    expect(screen.getByText(/never leaves this device/i)).toBeInTheDocument();
  });

  it('starts one sign-in when the button is pressed', async () => {
    const signIn = vi.fn(async () => ({ status: 'signing-in' } as AuthState));
    useSessionMock.mockReturnValue(session({ signIn }));

    render(<OptimizerWorkspace />);
    await userEvent.click(screen.getByRole('button', { name: /continue with google/i }));

    expect(signIn).toHaveBeenCalledTimes(1);
  });

  it('shows a quiet status while the session is resolving', () => {
    useSessionMock.mockReturnValue(session({ state: { status: 'initializing' } }));

    render(<OptimizerWorkspace />);

    expect(screen.getByRole('status')).toHaveTextContent(/checking your session/i);
    expect(screen.queryByLabelText('Your prompt')).not.toBeInTheDocument();
  });

  it('shows the editor once signed in, without an auth prompt', () => {
    useSessionMock.mockReturnValue(session({ state: signedIn }));

    render(<OptimizerWorkspace service={{ optimize: vi.fn() }} />);

    expect(screen.getByLabelText('Your prompt')).toBeInTheDocument();
    expect(
      screen.queryByRole('heading', { name: /sign in to start optimizing/i }),
    ).not.toBeInTheDocument();
  });

  it('remembers an explicit offline choice across renders', async () => {
    useSessionMock.mockReturnValue(session());

    const { unmount } = render(<OptimizerWorkspace />);
    await userEvent.click(screen.getByRole('button', { name: /use offline mode instead/i }));
    await screen.findByLabelText('Your prompt');
    unmount();

    // Simulates reopening the popup: the choice must survive, because the popup is
    // destroyed every time it loses focus.
    render(<OptimizerWorkspace />);

    expect(screen.getByLabelText('Your prompt')).toBeInTheDocument();
    expect(
      screen.queryByRole('heading', { name: /sign in to start optimizing/i }),
    ).not.toBeInTheDocument();
  });

  // Each failure kind must be presented distinctly, and none may unlock the editor.
  it.each([
    ['cancelled', 'Sign-in cancelled'],
    ['denied', 'Permission not granted'],
    ['oauth_error', 'Google sign-in failed'],
    ['firebase_error', 'Account could not be linked'],
    ['backend_unreachable', 'Service unreachable'],
    ['backend_unauthorized', 'Session not accepted'],
    ['backend_unexpected', 'Unexpected response'],
  ] as const)('presents a %s failure without unlocking the editor', (kind, title) => {
    useSessionMock.mockReturnValue(
      session({ state: { status: 'error', kind, message: `msg for ${kind}` } }),
    );

    render(<OptimizerWorkspace />);

    expect(screen.getByRole('heading', { name: title })).toBeInTheDocument();
    expect(screen.getByText(`msg for ${kind}`)).toBeInTheDocument();
    expect(screen.queryByLabelText('Your prompt')).not.toBeInTheDocument();
    // A retry is always offered: none of these means "you did something wrong".
    expect(screen.getByRole('button', { name: /try signing in again|verify again/i })).toBeEnabled();
  });

  it('does not offer a sign-in button when the build is unconfigured', () => {
    globalThis.localStorage?.clear();
    useSessionMock.mockReturnValue(
      session({
        configured: false,
        state: {
          status: 'error',
          kind: 'not_configured',
          message: 'Sign-in is not configured in this build.',
        },
      }),
    );

    // With no cloud configuration the workspace resolves to offline, so the user gets
    // a working editor rather than a button that could never succeed.
    render(<OptimizerWorkspace />);

    expect(screen.queryByRole('button', { name: /continue with google/i })).not.toBeInTheDocument();
    expect(screen.getByLabelText('Your prompt')).toBeInTheDocument();
  });

  it('offers offline mode from a backend error too', async () => {
    useSessionMock.mockReturnValue(
      session({
        state: { status: 'error', kind: 'backend_unreachable', message: 'unreachable' },
      }),
    );

    render(<OptimizerWorkspace />);
    await userEvent.click(screen.getByRole('button', { name: /use offline mode instead/i }));

    expect(await screen.findByLabelText('Your prompt')).toBeInTheDocument();
  });
});
