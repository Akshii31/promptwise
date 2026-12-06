import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { OptimizerView } from '@/components/OptimizerWorkspace';
import type { UseSession } from '@/hooks/useSession';
import type { AuthState } from '@/services/auth-state';
import type { Engine } from '@/lib/engine';
import {
  OptimizationRequestError,
  OptimizationUnavailableError,
} from '@/services/optimization';
import type {
  OptimizationRequest,
  OptimizationResult,
  OptimizationService,
} from '@/types/optimization';
import { makeOptimizationResult } from '@/test/fixtures';

/**
 * These tests exercise the signed-in flow. The session is a stub because the real one
 * talks to Firebase; the gate itself is covered in `OptimizerGate.test.tsx`.
 */
function makeSession(overrides: Partial<UseSession> = {}): UseSession {
  return {
    configured: true,
    isWorking: false,
    state: {
      status: 'signed-in',
      user: { uid: 'user-1', displayName: 'Sam', email: 'sam@example.com', photoURL: null },
      verifiedUid: 'user-1',
    },
    signIn: vi.fn(async () => ({ status: 'signed-out' } as AuthState)),
    signOut: vi.fn(async () => ({ status: 'signed-out' } as AuthState)),
    ...overrides,
  };
}

function makeService(
  optimize: (request: OptimizationRequest) => Promise<OptimizationResult>,
) {
  return { optimize: vi.fn(optimize) };
}

function renderView(
  service: OptimizationService,
  session: UseSession = makeSession(),
  engine: Engine = 'service',
) {
  return render(
    <OptimizerView
      surface="popup"
      service={service}
      session={session}
      engine={engine}
      onEngineChange={vi.fn()}
      cloudAvailable
    />,
  );
}

async function typePrompt(prompt = 'Summarize the attached report.') {
  const user = userEvent.setup();
  await user.type(screen.getByLabelText('Your prompt'), prompt);
  return user;
}

describe('OptimizerView', () => {
  it('keeps Optimize disabled until a non-blank prompt is entered', async () => {
    const optimize = vi.fn(async () => makeOptimizationResult());
    renderView({ optimize });

    const button = screen.getByRole('button', { name: 'Optimize prompt' });
    expect(button).toBeDisabled();

    fireEvent.change(screen.getByLabelText('Your prompt'), { target: { value: '   ' } });
    expect(button).toBeDisabled();

    fireEvent.click(button);
    expect(optimize).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('Your prompt'), {
      target: { value: 'Real prompt' },
    });
    expect(button).toBeEnabled();
  });

  it('defaults to ChatGPT and Clarify', () => {
    renderView(makeService(async () => makeOptimizationResult()));

    expect(screen.getByRole('radio', { name: /ChatGPT/ })).toBeChecked();
    expect(screen.getByRole('radio', { name: 'Clarify' })).toBeChecked();
    expect(screen.getByText('Improve clarity and remove ambiguity.')).toBeInTheDocument();
  });

  it('switches the target model and mode, sending both in the request', async () => {
    const optimize = vi.fn(
      async (_request: OptimizationRequest): Promise<OptimizationResult> =>
        makeOptimizationResult(),
    );
    renderView({ optimize });

    const user = await typePrompt('Tighten this prompt.');
    await user.click(screen.getByRole('radio', { name: /Claude/ }));
    await user.click(screen.getByRole('radio', { name: 'Structured' }));

    expect(screen.getByRole('radio', { name: /Claude/ })).toBeChecked();
    expect(screen.getByRole('radio', { name: /ChatGPT/ })).not.toBeChecked();
    expect(screen.getByRole('radio', { name: 'Structured' })).toBeChecked();
    expect(
      screen.getByText('Organize complicated instructions into clear sections.'),
    ).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Optimize prompt' }));

    expect(optimize).toHaveBeenCalledWith({
      prompt: 'Tighten this prompt.',
      targetModel: 'claude',
      mode: 'structured',
    });
  });

  it('shows a loading state and ignores a second submission while in flight', async () => {
    let resolveOptimization: ((result: OptimizationResult) => void) | undefined;
    const optimize = vi.fn(
      () =>
        new Promise<OptimizationResult>((resolve) => {
          resolveOptimization = resolve;
        }),
    );
    renderView({ optimize });

    const user = await typePrompt('Draft a project update.');
    await user.click(screen.getByRole('button', { name: 'Optimize prompt' }));

    const loadingButton = screen.getByRole('button', { name: /Optimizing/ });
    expect(loadingButton).toBeDisabled();
    expect(loadingButton).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByLabelText('Your prompt')).toBeDisabled();

    fireEvent.click(loadingButton);
    expect(optimize).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveOptimization?.(makeOptimizationResult());
    });

    expect(await screen.findByRole('heading', { name: 'Optimized prompt' })).toBeInTheDocument();
    expect(screen.getByText('Draft a project update.')).toBeInTheDocument();
    expect(
      screen.getByText('Summarize the attached report in five bullet points.'),
    ).toBeInTheDocument();
  });

  it('offers a retry when the service is unreachable', async () => {
    const optimize = vi
      .fn<OptimizationService['optimize']>()
      .mockRejectedValueOnce(new OptimizationUnavailableError())
      .mockResolvedValueOnce(makeOptimizationResult());
    renderView({ optimize });

    const user = await typePrompt('Explain caching to a junior developer.');
    await user.click(screen.getByRole('button', { name: 'Optimize prompt' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Optimization unavailable');

    await user.click(screen.getByRole('button', { name: 'Try again' }));

    expect(await screen.findByRole('heading', { name: 'Optimized prompt' })).toBeInTheDocument();
    expect(optimize).toHaveBeenCalledTimes(2);
  });

  it('does not offer a retry on an unexpected failure and hides internals', async () => {
    const optimize = vi.fn<OptimizationService['optimize']>().mockRejectedValue(
      new Error('upstream down at 10.0.0.4'),
    );
    renderView({ optimize });

    const user = await typePrompt('Anything');
    await user.click(screen.getByRole('button', { name: 'Optimize prompt' }));

    const alert = await screen.findByRole('alert');
    await waitFor(() => expect(alert).toHaveTextContent('Optimization failed'));
    expect(alert).not.toHaveTextContent('10.0.0.4');
    expect(alert).toHaveTextContent(/Something went wrong/);
  });

  it('signs the user out and asks them to sign in again on 401', async () => {
    const signOut = vi.fn(async () => ({ status: 'signed-out' } as AuthState));
    const session = makeSession({ signOut });
    const optimize = vi
      .fn<OptimizationService['optimize']>()
      .mockRejectedValue(new OptimizationRequestError('Session expired.', 'unauthorized'));
    renderView({ optimize }, session);

    const user = await typePrompt('Anything');
    await user.click(screen.getByRole('button', { name: 'Optimize prompt' }));

    const alert = await screen.findByRole('alert');
    await waitFor(() => expect(alert).toHaveTextContent('Session expired'));
    expect(signOut).toHaveBeenCalled();
    // No inline retry: the user must sign in again first.
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
  });

  it('returns to the editor when optimizing another prompt', async () => {
    renderView(makeService(async () => makeOptimizationResult()));

    const user = await typePrompt('Translate this into plain English.');
    await user.click(screen.getByRole('button', { name: 'Optimize prompt' }));
    await screen.findByRole('heading', { name: 'Optimized prompt' });

    await user.click(screen.getByRole('button', { name: 'Optimize another prompt' }));

    expect(screen.getByLabelText('Your prompt')).toHaveValue('Translate this into plain English.');
    expect(screen.getByRole('button', { name: 'Optimize prompt' })).toBeInTheDocument();
  });

  it('shows the signed-in identity and can sign out', async () => {
    const signOut = vi.fn(async () => ({ status: 'signed-out' } as AuthState));
    renderView(makeService(async () => makeOptimizationResult()), makeSession({ signOut }));

    expect(screen.getByText('sam@example.com')).toBeInTheDocument();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(signOut).toHaveBeenCalled();
  });

  it('states that the prompt is sent to the service, not that it stays local', () => {
    renderView(makeService(async () => makeOptimizationResult()));

    expect(screen.getByText(/sent to the PromptWise service/i)).toBeInTheDocument();
    expect(screen.queryByText(/stays in this panel/i)).not.toBeInTheDocument();
  });
});

describe('OptimizerView in offline mode', () => {
  it('never claims the prompt is sent anywhere', () => {
    renderView(makeService(async () => makeOptimizationResult()), makeSession(), 'local');

    expect(screen.getByText(/never leaves this device/i)).toBeInTheDocument();
    expect(screen.queryByText(/sent to the PromptWise service/i)).not.toBeInTheDocument();
  });

  it('labels the engine as offline in the toggle', () => {
    renderView(makeService(async () => makeOptimizationResult()), makeSession(), 'local');

    expect(screen.getByRole('radio', { name: /Offline/ })).toBeChecked();
    expect(screen.getByRole('radio', { name: /Cloud/ })).not.toBeChecked();
  });

  it('hides the account controls, which do nothing offline', () => {
    renderView(makeService(async () => makeOptimizationResult()), makeSession(), 'local');

    expect(screen.queryByText('sam@example.com')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Sign out' })).not.toBeInTheDocument();
  });

  it('reports the engine change when the toggle is used', async () => {
    const onEngineChange = vi.fn();
    render(
      <OptimizerView
        surface="popup"
        service={makeService(async () => makeOptimizationResult())}
        session={makeSession()}
        engine="local"
        onEngineChange={onEngineChange}
        cloudAvailable
      />,
    );

    await userEvent.click(screen.getByRole('radio', { name: 'Cloud' }));

    expect(onEngineChange).toHaveBeenCalledWith('service');
  });

  it('disables the cloud option in a build without configuration', () => {
    render(
      <OptimizerView
        surface="popup"
        service={makeService(async () => makeOptimizationResult())}
        session={makeSession()}
        engine="local"
        onEngineChange={vi.fn()}
        cloudAvailable={false}
      />,
    );

    expect(screen.getByRole('radio', { name: 'Cloud' })).toBeDisabled();
    expect(screen.getByText(/not configured in this build/i)).toBeInTheDocument();
  });
});
