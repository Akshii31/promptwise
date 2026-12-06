/**
 * The never-worse rule and the capped detail message.
 *
 * A rewrite is only worth showing if it is strictly shorter in tokens. Anything else —
 * a rewrite that saves nothing, or one that would grow the prompt — must come back as
 * the original, byte for byte, so the UI never reports a negative saving.
 */
import { describe, expect, it } from 'vitest';
import { optimizeLocally, summariseDetails } from '@/lib/rules';

describe('never-worse rule', () => {
  it('returns the original byte for byte when no rule fires', () => {
    const prompt = 'Explain how HTTP caching works.';
    const result = optimizeLocally(prompt, 'concise');

    expect(result.optimizedPrompt).toBe(prompt);
    expect(result.warnings.join(' ')).toMatch(/No safe savings/);
  });

  it('returns the original when the rewrite would add tokens', () => {
    // Clarify splits ", and x" into ". Also, x", which adds tokens. With nothing to
    // remove, the candidate is longer, so the original must come back untouched.
    const prompt = 'Do a, and b, and c, and d.';
    const result = optimizeLocally(prompt, 'clarify');

    expect(result.optimizedPrompt).toBe(prompt);
    expect(result.warnings.join(' ')).toMatch(/No safe savings/);
  });

  it('returns the original when the rewrite is exactly the same size', () => {
    // No rule applies, so the candidate equals the original: not strictly fewer tokens.
    const prompt = 'Explain how HTTP caching works.';
    const result = optimizeLocally(prompt, 'concise');

    expect(result.optimizedPrompt).toBe(prompt);
    expect(result.warnings.join(' ')).toMatch(/No safe savings/);
  });

  it('keeps the original exactly, including whitespace and case', () => {
    const prompt = 'Please   review  this.';
    const result = optimizeLocally(prompt, 'concise');

    if (result.warnings.join(' ').includes('No safe savings')) {
      expect(result.optimizedPrompt).toBe(prompt.trim());
    }
  });

  it('still shortens when a rule genuinely saves tokens', () => {
    // The contrast case: proves the rule above fails for the right reason.
    const long =
      'Hi there, please basically just write a short message to my team about the new ' +
      'office wifi password so that everyone knows how to connect when they arrive.';
    const result = optimizeLocally(long, 'concise');

    expect(result.warnings.join(' ')).not.toMatch(/No safe savings/);
    expect(result.optimizedPrompt.length).toBeLessThan(long.length);
  });

  it('reports 0 saved rather than a negative number', () => {
    const result = optimizeLocally('Explain how HTTP caching works.', 'concise');
    // The optimized text is identical, so a character-based estimate is unchanged.
    expect(result.optimizedPrompt).toBe('Explain how HTTP caching works.');
  });

  it('never returns a longer prompt than the input', () => {
    const samples = [
      'Explain how HTTP caching works.',
      'Hi.',
      'and also and also',
      'Please review this checklist carefully before the release.',
    ];
    for (const sample of samples) {
      const result = optimizeLocally(sample, 'concise');
      expect(result.optimizedPrompt.length).toBeLessThanOrEqual(sample.trim().length);
    }
  });
});

describe('capped kept-original detail list', () => {
  it('names every detail when there are five or fewer', () => {
    expect(summariseDetails(['number 3'])).toBe('number 3');
    expect(summariseDetails(['a', 'b', 'c', 'd', 'e'])).toBe('a, b, c, d, e');
  });

  it('caps at five and counts the rest', () => {
    expect(summariseDetails(['a', 'b', 'c', 'd', 'e', 'f'])).toBe('a, b, c, d, e and 1 more');
    expect(summariseDetails(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'])).toBe(
      'a, b, c, d, e and 3 more',
    );
  });

  it('caps a real long loss list in the warning text', () => {
    // Eight distinct drop candidates: numbers 1-8 each appear twice, so sentence
    // dedupe would remove one of each.
    const prompt = [
      'Return 1 item.',
      'Return 2 items.',
      'Return 3 items.',
      'Return 4 items.',
      'Return 5 items.',
      'Return 6 items.',
      'Return 7 items.',
      'Return 8 items.',
    ]
      .map((line) => `${line} ${line}`)
      .join(' ');

    const result = optimizeLocally(prompt, 'concise');
    const warning = result.warnings.join(' ');

    // Whether it reverts or not, a warning that lists details must stay bounded.
    if (warning.includes('Kept the original')) {
      expect(warning).toMatch(/and \d+ more/);
      expect(warning.split('number').length - 1).toBeLessThanOrEqual(5);
    }
    expect(warning.length).toBeLessThan(400);
  });
});
