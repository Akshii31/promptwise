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
      screen.getByText(
        'Unavailable: there is no reliable counter for this target model, so no figure is shown.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/\d+%/)).not.toBeInTheDocument();
  });

  it('explains that a non-ChatGPT target has no honest token count', () => {
    renderResults({
      originalTokenCount: null,
      optimizedTokenCount: null,
      tokensSaved: null,
      reductionPercent: null,
      tokenCountMethod: null,
    });

    expect(screen.getByText(/no reliable counter for this target model/)).toBeInTheDocument();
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

  // A fallback is the service admitting it could not safely rewrite anything. Showing
  // it as an ordinary result would claim a saving that never happened.
  describe('when the service fell back to the original prompt', () => {
    it('says no safe rewrite was found, and that nothing was saved', () => {
      renderResults({ fallbackUsed: true, tokensSaved: 0 });

      expect(screen.getByText('No safe rewrite was found')).toBeInTheDocument();
      expect(screen.getByText(/Nothing was saved\./)).toBeInTheDocument();
      expect(screen.getByText(/shown unchanged so nothing is lost/)).toBeInTheDocument();
    });

    it('retitles the result as the original rather than an optimized prompt', () => {
      renderResults({ fallbackUsed: true });

      expect(
        screen.getByRole('heading', { name: 'Your original prompt' }),
      ).toBeInTheDocument();
      expect(
        screen.queryByRole('heading', { name: 'Optimized prompt' }),
      ).not.toBeInTheDocument();
    });

    it('shows the unchanged prompt in the copy panel', () => {
      renderResults({
        fallbackUsed: true,
        optimizedPrompt: 'Deploy to https://api.example.com and set retries to 5.',
      });

      expect(
        screen.getByRole('heading', { name: 'Prompt you will use (unchanged)' }),
      ).toBeInTheDocument();
      expect(
        screen.getByText('Deploy to https://api.example.com and set retries to 5.'),
      ).toBeInTheDocument();
    });

    it('reports zero saved instead of a fabricated reduction', () => {
      renderResults({
        fallbackUsed: true,
        tokensSaved: 0,
        reductionPercent: 0,
        originalTokenCount: null,
        optimizedTokenCount: null,
      });

      // "Saved" and "Reduction" are real zeroes, not a positive number.
      expect(screen.getByText('0%')).toBeInTheDocument();
      const saved = screen.getByText('Saved').parentElement;
      expect(saved).toHaveTextContent('0');
      expect(saved).not.toHaveTextContent('%');
    });

    it('still lets the user copy the prompt', () => {
      const writeText = vi.fn(async () => undefined);
      mockClipboard(writeText);
      renderResults({ fallbackUsed: true, optimizedPrompt: 'Keep this exactly as is.' });

      fireEvent.click(screen.getByRole('button', { name: 'Copy optimized prompt' }));

      expect(writeText).toHaveBeenCalledWith('Keep this exactly as is.');
    });
  });
});
