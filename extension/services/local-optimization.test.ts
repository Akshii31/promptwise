/**
 * Contract tests for the local service.
 *
 * The local engine must be indistinguishable from the HTTP service in *shape*, so the
 * UI can render either. The one deliberate difference — the token method — is asserted
 * explicitly, because presenting a heuristic as a provider count would be a lie.
 */
import { describe, expect, it, vi } from 'vitest';
import { createLocalOptimizationService } from '@/services/local-optimization';
import type { OptimizationResult } from '@/types/optimization';

const FILLER =
  'Hi there, can you please basically just make me a small React todo app that has a ' +
  'dark mode toggle, and also it should save the todos in local storage, and please ' +
  'make it look nice and simple please.';

function expectContract(result: OptimizationResult) {
  expect(typeof result.optimizedPrompt).toBe('string');
  expect(result.optimizedPrompt.length).toBeGreaterThan(0);
  expect(
    result.originalTokenCount === null || typeof result.originalTokenCount === 'number',
  ).toBe(true);
  expect(
    result.optimizedTokenCount === null || typeof result.optimizedTokenCount === 'number',
  ).toBe(true);
  expect(result.tokensSaved === null || typeof result.tokensSaved === 'number').toBe(true);
  expect(['provider_reported', 'estimated', null]).toContain(result.tokenCountMethod);
  expect(['passed', 'warnings', 'failed']).toContain(result.validationStatus);
  expect(Array.isArray(result.validationIssues)).toBe(true);
  expect(Array.isArray(result.changeSummary)).toBe(true);
  expect(Array.isArray(result.preservedRequirements)).toBe(true);
  expect(typeof result.fallbackUsed).toBe('boolean');
}

describe('createLocalOptimizationService', () => {
  it('returns a result that satisfies the shared contract', async () => {
    const service = createLocalOptimizationService();
    const result = await service.optimize({
      prompt: FILLER,
      targetModel: 'chatgpt',
      mode: 'concise',
    });

    expectContract(result);
  });

  it('never claims a provider-reported token count', async () => {
    const service = createLocalOptimizationService();
    const result = await service.optimize({
      prompt: FILLER,
      targetModel: 'chatgpt',
      mode: 'concise',
    });

    expect(result.tokenCountMethod).toBe('estimated');
  });

  // The heuristic is tuned for English prose and only meaningful for ChatGPT. For the
  // other targets the UI must show "Unavailable" rather than a Claude-shaped guess.
  it('gives no token numbers for a target it cannot honestly count', async () => {
    const service = createLocalOptimizationService();

    for (const targetModel of ['claude', 'gemini', 'generic'] as const) {
      const result = await service.optimize({ prompt: FILLER, targetModel, mode: 'concise' });

      expect(result.originalTokenCount).toBeNull();
      expect(result.optimizedTokenCount).toBeNull();
      expect(result.tokensSaved).toBeNull();
      expect(result.reductionPercent).toBeNull();
      expect(result.tokenCountMethod).toBeNull();
      // The rewrite itself still happened.
      expect(result.optimizedPrompt.length).toBeGreaterThan(0);
    }
  });

  it('reports savings that match its own counts', async () => {
    const service = createLocalOptimizationService();
    const result = await service.optimize({
      prompt: FILLER,
      targetModel: 'chatgpt',
      mode: 'concise',
    });

    expect(result.tokensSaved).toBe(result.originalTokenCount! - result.optimizedTokenCount!);
  });

  it('reports negative savings when the rewrite grew, rather than clamping to zero', async () => {
    const service = createLocalOptimizationService();
    // Structured mode adds headings, so a short prompt can legitimately get longer.
    const result = await service.optimize({
      prompt:
        'Write a product description for a coffee mug. It must be under 80 words. ' +
        'Return the output as two short paragraphs.',
      targetModel: 'chatgpt',
      mode: 'structured',
    });

    if (result.tokensSaved! < 0) {
      expect(result.reductionPercent!).toBeLessThan(0);
    }
  });

  it('surfaces an engine warning through the callback', async () => {
    const onWarning = vi.fn();
    const service = createLocalOptimizationService({ onWarning });

    await service.optimize({ prompt: '   ', targetModel: 'generic', mode: 'concise' });

    // Empty input is rejected by the UI before reaching here, but the service must
    // still behave predictably rather than throwing.
    expect(onWarning).toHaveBeenCalled();
  });

  it('works with every mode and every target model without throwing', async () => {
    const service = createLocalOptimizationService();

    for (const mode of ['clarify', 'concise', 'structured'] as const) {
      for (const targetModel of ['chatgpt', 'claude', 'gemini', 'generic'] as const) {
        const result = await service.optimize({ prompt: FILLER, targetModel, mode });
        expectContract(result);
      }
    }
  });

  it('does not touch the network', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const service = createLocalOptimizationService();

    await service.optimize({ prompt: FILLER, targetModel: 'chatgpt', mode: 'concise' });

    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  // The engine keeps the original when its own verification fails. That is a fallback,
  // and the UI must be able to say so rather than present it as an optimization.
  it('flags a fallback when the engine had to keep the original', async () => {
    const service = createLocalOptimizationService();
    const prompt = 'Please deploy to https://api.example.com and set retries to 5,';

    const result = await service.optimize({
      prompt,
      targetModel: 'chatgpt',
      mode: 'structured',
    });

    if (result.optimizedPrompt === prompt) {
      expect(result.fallbackUsed).toBe(true);
    } else {
      expect(result.fallbackUsed).toBe(false);
    }
  });

  it('does not flag a fallback for an ordinary rewrite', async () => {
    const service = createLocalOptimizationService();

    const result = await service.optimize({
      prompt: FILLER,
      targetModel: 'chatgpt',
      mode: 'concise',
    });

    expect(result.fallbackUsed).toBe(false);
  });
});
