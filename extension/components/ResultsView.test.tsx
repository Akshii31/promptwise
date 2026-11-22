import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ResultsView } from '@/components/ResultsView';
import { makeOptimizationResult } from '@/test/fixtures';

function renderResults(
  overrides: Parameters<typeof makeOptimizationResult>[0] = {},
  onOptimizeAnother = vi.fn(),
) {
  const result = makeOptimizationResult(overrides);
  render(
    <ResultsView
      originalPrompt="Make this shorter please, and also keep it clear, and also friendly."
      result={result}
      onOptimizeAnother={onOptimizeAnother}
    />,
  );
  return { result, onOptimizeAnother };
}

function mockClipboard(writeText: (text: string) => Promise<void>) {
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText },
  });
}

afterEach(() => {
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: undefined,
  });
});

describe('ResultsView', () => {
  it('shows the original prompt, optimized prompt, and real metrics', () => {
    renderResults();

    expect(screen.getByRole('heading', { name: 'Optimized prompt' })).toBeInTheDocument();
    expect(
      screen.getByText('Make this shorter please, and also keep it clear, and also friendly.'),
    ).toBeInTheDocument();
    expect(
      screen.getByText('Summarize the attached report in five bullet points.'),
    ).toBeInTheDocument();

    expect(screen.getByText('24')).toBeInTheDocument();
    expect(screen.getByText('18')).toBeInTheDocument();
    expect(screen.getByText('6')).toBeInTheDocument();
    expect(screen.getByText('25%')).toBeInTheDocument();
    expect(
      screen.getByText('Token counts reported by the selected provider.'),
    ).toBeInTheDocument();
    expect(screen.getByText('Removed duplicated instructions.')).toBeInTheDocument();
    expect(screen.getByText('Valid')).toBeInTheDocument();
  });

  it('renders Unavailable for every missing metric instead of inventing numbers', () => {
    renderResults({
      originalTokenCount: null,
      optimizedTokenCount: null,
      tokensSaved: null,
      reductionPercent: null,
      tokenCountMethod: null,
    });

    expect(screen.getAllByText('Unavailable')).toHaveLength(4);
    expect(
      screen.getByText('Unavailable until the optimization service is connected.'),
    ).toBeInTheDocument();
    expect(screen.queryByText(/\d+%/)).not.toBeInTheDocument();
  });

  it('marks estimated token counts as estimates', () => {
    renderResults({ tokenCountMethod: 'estimated' });

    expect(
      screen.getByText('Token counts are estimates, not provider-reported totals.'),
    ).toBeInTheDocument();
  });

  it('shows validation warnings and their notes', () => {
    renderResults({
      validationStatus: 'warnings',
      validationIssues: ['The optimized prompt no longer asks for a word limit.'],
    });

    expect(screen.getByText('Warnings')).toBeInTheDocument();
    expect(
      screen.getByText('The optimized prompt no longer asks for a word limit.'),
    ).toBeInTheDocument();
  });

  it('reports a missing rewritten prompt as Unavailable and blocks copying', () => {
    renderResults({ optimizedPrompt: '   ' });

    expect(screen.getAllByText('Unavailable').length).toBeGreaterThanOrEqual(1);
    expect(
      screen.getByText('The optimization service did not return a rewritten prompt.'),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copy optimized prompt' })).toBeDisabled();
  });

  it('copies the optimized prompt to the clipboard', async () => {
    const writeText = vi.fn(async () => undefined);
    mockClipboard(writeText);
    renderResults();

    fireEvent.click(screen.getByRole('button', { name: 'Copy optimized prompt' }));

    expect(writeText).toHaveBeenCalledWith(
      'Summarize the attached report in five bullet points.',
    );
    expect(await screen.findByRole('status')).toHaveTextContent('Copied to clipboard.');
    expect(screen.getByRole('button', { name: 'Copied' })).toBeInTheDocument();
  });

  it('explains how to recover when the clipboard write fails', async () => {
    mockClipboard(vi.fn(async () => Promise.reject(new Error('denied'))));
    renderResults();

    fireEvent.click(screen.getByRole('button', { name: 'Copy optimized prompt' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Copy failed. Select the text and copy it manually.',
    );
    expect(screen.getByRole('button', { name: 'Copy optimized prompt' })).toBeInTheDocument();
  });

  it('calls onOptimizeAnother when the user starts over', () => {
    const onOptimizeAnother = vi.fn();
    renderResults({}, onOptimizeAnother);

    fireEvent.click(screen.getByRole('button', { name: 'Optimize another prompt' }));

    expect(onOptimizeAnother).toHaveBeenCalledTimes(1);
  });
});
