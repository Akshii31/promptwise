import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { OptimizerWorkspace } from '@/components/OptimizerWorkspace';
import type {
  OptimizationRequest,
  OptimizationResult,
  OptimizationService,
} from '@/types/optimization';
import { makeOptimizationResult } from '@/test/fixtures';

function makeService(
  optimize: (request: OptimizationRequest) => Promise<OptimizationResult>,
) {
  return { optimize: vi.fn(optimize) };
}

async function typePrompt(prompt = 'Summarize the attached report.') {
  const user = userEvent.setup();
  await user.type(screen.getByLabelText('Your prompt'), prompt);
  return user;
}

describe('OptimizerWorkspace', () => {
  it('keeps Optimize disabled until a non-blank prompt is entered', async () => {
    const optimize = vi.fn(async () => makeOptimizationResult());
    const service: OptimizationService = { optimize };
    render(<OptimizerWorkspace service={service} />);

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
    render(<OptimizerWorkspace service={makeService(async () => makeOptimizationResult())} />);

    expect(screen.getByRole('radio', { name: /ChatGPT/ })).toBeChecked();
    expect(screen.getByRole('radio', { name: 'Clarify' })).toBeChecked();
    expect(
      screen.getByText('Improve clarity and remove ambiguity.'),
    ).toBeInTheDocument();
  });

  it('switches the target model and mode, sending both in the request', async () => {
    const optimize = vi.fn(
      async (_request: OptimizationRequest): Promise<OptimizationResult> =>
        makeOptimizationResult(),
    );
    render(<OptimizerWorkspace service={{ optimize }} />);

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

  it('reports that optimization is unavailable instead of faking a result', async () => {
    render(<OptimizerWorkspace />);

    const user = await typePrompt();
    await user.click(screen.getByRole('button', { name: 'Optimize prompt' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Optimization unavailable');
    expect(alert).toHaveTextContent(/not connected yet/);
    expect(alert).toHaveTextContent(/not sent anywhere/);

    expect(screen.queryByRole('heading', { name: 'Optimized prompt' })).not.toBeInTheDocument();
    expect(screen.queryByText('Saved')).not.toBeInTheDocument();
  });

  it('shows a loading state and ignores a second submission while in flight', async () => {
    let resolveOptimization: ((result: OptimizationResult) => void) | undefined;
    const optimize = vi.fn(
      () =>
        new Promise<OptimizationResult>((resolve) => {
          resolveOptimization = resolve;
        }),
    );
    render(<OptimizerWorkspace service={{ optimize }} />);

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

    expect(
      await screen.findByRole('heading', { name: 'Optimized prompt' }),
    ).toBeInTheDocument();
    expect(screen.getByText('Draft a project update.')).toBeInTheDocument();
    expect(screen.getByText('Summarize the attached report in five bullet points.')).toBeInTheDocument();
  });

  it('retries after a failure and renders the returned result', async () => {
    const optimize = vi
      .fn<OptimizationService['optimize']>()
      .mockRejectedValueOnce(new Error('upstream down'))
      .mockResolvedValueOnce(makeOptimizationResult());
    render(<OptimizerWorkspace service={{ optimize }} />);

    const user = await typePrompt('Explain caching to a junior developer.');
    await user.click(screen.getByRole('button', { name: 'Optimize prompt' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Optimization failed');
    expect(alert).toHaveTextContent('Something went wrong while optimizing. Please try again.');
    expect(alert).not.toHaveTextContent('upstream down');

    await user.click(screen.getByRole('button', { name: 'Try again' }));

    expect(
      await screen.findByRole('heading', { name: 'Optimized prompt' }),
    ).toBeInTheDocument();
    expect(optimize).toHaveBeenCalledTimes(2);
  });

  it('returns to the editor when optimizing another prompt', async () => {
    render(<OptimizerWorkspace service={makeService(async () => makeOptimizationResult())} />);

    const user = await typePrompt('Translate this into plain English.');
    await user.click(screen.getByRole('button', { name: 'Optimize prompt' }));
    await screen.findByRole('heading', { name: 'Optimized prompt' });

    await user.click(screen.getByRole('button', { name: 'Optimize another prompt' }));

    expect(screen.getByLabelText('Your prompt')).toHaveValue('Translate this into plain English.');
    expect(screen.getByRole('button', { name: 'Optimize prompt' })).toBeInTheDocument();
  });
});
