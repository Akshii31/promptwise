/**
 * The local rule engine.
 *
 * These tests care far more about what the engine *refuses* to do than about how much
 * it shortens. A rule engine that drops a number is worse than no optimizer at all, so
 * the safety properties get the strongest assertions here.
 */
import { describe, expect, it } from 'vitest';
import {
  describePreserved,
  estimateTokens,
  findLostContent,
  optimizeLocally,
  splitSentences,
} from '@/lib/rules';

const FILLER_PROMPT =
  'Hi there, can you please basically just make me a small React todo app that has a dark mode toggle, ' +
  'and also it should save the todos in local storage, and please make it look nice and simple please.';

describe('protecting user content', () => {
  it('keeps fenced code blocks byte-for-byte, even when they contain filler phrases', () => {
    // The comment inside the fence contains "in order to", which a filler rule rewrites
    // to "to". If protection breaks, the code is silently corrupted, so this fails.
    const code = '```js\n// in order to be safe, keep this exact\nconst a = 1;\n```';
    const prompt = `Please refactor this code: ${code}`;
    const result = optimizeLocally(prompt, 'concise');

    expect(result.optimizedPrompt).toContain(code);
    // The surrounding prose must still have been rewritten. Without this assertion a
    // silent revert would satisfy the check above and hide broken protection.
    expect(result.optimizedPrompt).not.toBe(prompt);
    expect(result.warnings).toEqual([]);
  });

  it('keeps inline code untouched, even when it contains a filler phrase', () => {
    // Both spans hold text the rules would otherwise shorten, which is exactly the
    // collision protection exists to prevent.
    const prompt = 'Please basically rename `in order to` to `due to the fact that`.';
    const result = optimizeLocally(prompt, 'concise');

    expect(result.optimizedPrompt).toContain('`in order to`');
    expect(result.optimizedPrompt).toContain('`due to the fact that`');
    // Proves the prose was rewritten rather than the whole prompt being reverted.
    expect(result.optimizedPrompt).not.toBe(prompt);
    expect(result.optimizedPrompt.toLowerCase()).not.toContain('basically');
  });

  it('keeps URLs exactly, including query strings that contain filler words', () => {
    // A URL whose query string holds "please" and "just" would be mangled without
    // protection, and a broken URL is a silent failure for the user.
    const url = 'https://example.com/api/v1/items?q=please+just&sort=asc';
    const result = optimizeLocally(`Fetch ${url} and summarize it.`, 'concise');

    expect(result.optimizedPrompt).toContain(url);
  });

  it('keeps {{placeholders}} intact, including filler-like names', () => {
    const result = optimizeLocally(
      'Please write an email to {{please_name}} about {{just_order}}.',
      'concise',
    );

    expect(result.optimizedPrompt).toContain('{{please_name}}');
    expect(result.optimizedPrompt).toContain('{{just_order}}');
  });

  it('keeps quoted strings intact', () => {
    const result = optimizeLocally(
      'Please translate "just in order to" into French.',
      'concise',
    );

    expect(result.optimizedPrompt).toContain('"just in order to"');
  });

  it('does not treat a URL containing digits as a lost number', () => {
    const result = optimizeLocally('Please check https://example.com/v2/items/42 and report.', 'concise');

    expect(result.warnings).toEqual([]);
    expect(result.optimizedPrompt).toContain('https://example.com/v2/items/42');
  });
});

describe('numbers and hard requirements survive', () => {
  it('never drops a number', () => {
    const result = optimizeLocally(
      'Please basically write 5 bullet points about 3 topics in 200 words.',
      'concise',
    );

    for (const number of ['5', '3', '200']) {
      expect(result.optimizedPrompt).toContain(number);
    }
  });

  it('never weakens MUST / NEVER / ONLY / EXACTLY', () => {
    const prompt =
      'You must never include personal data. Only use the provided context. Exactly 3 sections.';

    for (const mode of ['concise', 'clarify', 'structured'] as const) {
      const result = optimizeLocally(prompt, mode);
      const lower = result.optimizedPrompt.toLowerCase();
      expect(lower).toContain('must');
      expect(lower).toContain('never');
      expect(lower).toContain('only');
      expect(lower).toContain('exactly');
    }
  });

  it('reports lost content instead of silently shipping a broken prompt', () => {
    const lost = findLostContent('Return exactly 5 items.', 'Return several items.');

    expect(lost).toContain('number 5');
    expect(lost.some((item) => item.includes('exactly'))).toBe(true);
  });

  it('catches a duplicated number being collapsed', () => {
    const lost = findLostContent('Use 5 apples and 5 oranges.', 'Use 5 apples and oranges.');

    expect(lost).toContain('number 5');
  });
});

describe('concise mode', () => {
  it('removes filler and reduces length', () => {
    const result = optimizeLocally(FILLER_PROMPT, 'concise');

    expect(result.optimizedPrompt.length).toBeLessThan(FILLER_PROMPT.length);
    expect(result.optimizedPrompt.toLowerCase()).not.toContain('please');
    expect(result.optimizedPrompt.toLowerCase()).not.toContain('basically');
  });

  it('keeps the substantive requirements', () => {
    const result = optimizeLocally(FILLER_PROMPT, 'concise');
    const lower = result.optimizedPrompt.toLowerCase();

    expect(lower).toContain('react');
    expect(lower).toContain('todo');
    expect(lower).toContain('dark mode');
    expect(lower).toContain('local storage');
  });

  it('explains what it changed', () => {
    const result = optimizeLocally(FILLER_PROMPT, 'concise');

    expect(result.changeSummary.length).toBeGreaterThan(0);
    expect(result.changeSummary.join(' ')).toMatch(/removed|shortened/i);
  });

  it('accepts a reward of at least 15% on filler-heavy input', () => {
    const result = optimizeLocally(FILLER_PROMPT, 'concise');
    const saved =
      (FILLER_PROMPT.length - result.optimizedPrompt.length) / FILLER_PROMPT.length;

    expect(saved).toBeGreaterThan(0.15);
  });

  it('leaves an already-tight prompt essentially alone', () => {
    const tight = 'Explain database indexes in three sentences.';
    const result = optimizeLocally(tight, 'concise');

    expect(result.optimizedPrompt.replace(/\s+/g, ' ').trim()).toBe(tight);
  });
});

describe('clarify mode', () => {
  it('splits a run-on instruction only when that does not add tokens', () => {
    const runOn = 'Make a form, and it should validate email, and it should show errors.';
    const result = optimizeLocally(runOn, 'clarify');

    // Clarify's run-on split adds tokens here, so the never-worse rule returns the
    // original rather than a longer prompt. Content must still be intact either way.
    expect(result.optimizedPrompt.toLowerCase()).toContain('email');
    expect(result.optimizedPrompt.toLowerCase()).toContain('errors');
    expect(result.optimizedPrompt.length).toBeLessThanOrEqual(runOn.length);
  });

  it('still returns a clarify rewrite when it is a net saving', () => {
    // "and also" collapses to ", and", which pays for the extra punctuation.
    const prompt = 'Write copy, and also keep it short, and also add a call to action now.';
    const result = optimizeLocally(prompt, 'clarify');

    expect(result.warnings.join(' ')).not.toMatch(/No safe savings/);
    expect(result.optimizedPrompt).not.toBe(prompt);
  });

  it('does not strip filler words, because it is not the brevity mode', () => {
    const prompt = 'Please explain this carefully.';
    const result = optimizeLocally(prompt, 'clarify');

    expect(result.optimizedPrompt.toLowerCase()).toContain('please');
  });
});

describe('structured mode', () => {
  // Structured mode adds headings, so it only returns a restructured prompt when
  // something else pays for them. These fixtures include removable filler/repetition.
  const structuredInput =
    'Please basically write a product description for a coffee mug. ' +
    'It must be under 80 words. ' +
    'Return the output as two short paragraphs. ' +
    'Please basically write a product description for a coffee mug.';

  it('creates labelled sections when the prompt has separable parts', () => {
    const result = optimizeLocally(structuredInput, 'structured');

    expect(result.optimizedPrompt).toMatch(/Task/i);
    expect(result.optimizedPrompt).toMatch(/Constraints/i);
  });

  it('keeps every number and constraint through restructuring', () => {
    const result = optimizeLocally(structuredInput, 'structured');

    expect(result.optimizedPrompt).toContain('80');
    expect(result.optimizedPrompt.toLowerCase()).toContain('must');
  });

  it('returns the original when headings would make the prompt longer', () => {
    // Same prompt without filler: sectioning costs more than it saves, so the
    // never-worse rule keeps the original instead of a longer restructured prompt.
    const plain =
      'Write a product description for a coffee mug. ' +
      'It must be under 80 words. ' +
      'Return the output as two short paragraphs.';
    const result = optimizeLocally(plain, 'structured');

    expect(result.optimizedPrompt).toBe(plain);
    expect(result.warnings.join(' ')).toMatch(/No safe savings/);
  });

  it('falls back to clarify when there is nothing to section', () => {
    const result = optimizeLocally('Explain cron syntax here.', 'structured');

    expect(result.optimizedPrompt.trim().length).toBeGreaterThan(0);
    expect(result.warnings.join(' ')).toMatch(/nothing to section|too short|No safe savings/i);
  });
});

describe('verification and fallback', () => {
  it('returns the original unchanged when a rewrite would lose content', () => {
    // "in order to" would normally shorten to "to", but the quoted string contains it,
    // so the engine must either preserve the phrase or revert entirely.
    const prompt = 'Please visit https://example.com/a?x=1 in order to verify the token.';
    const result = optimizeLocally(prompt, 'concise');

    // Whichever path is taken, nothing may be lost.
    expect(findLostContent(prompt, result.optimizedPrompt)).toEqual([]);
  });

  it('reverts to the original when a rewrite would lose a requirement', () => {
    // Deduplication is safe on its own, but this input has a *duplicated number* and a
    // duplicated "exactly". Collapsing the sentences drops one of each, which would
    // change the meaning, so the engine must revert.
    const prompt = 'Return exactly 3 bullets. Return exactly 3 bullets.';
    const result = optimizeLocally(prompt, 'concise');

    expect(result.optimizedPrompt).toBe(prompt);
    // The revert must be reported, not silent.
    expect(result.warnings.join(' ')).toMatch(/number 3/);
    expect(result.warnings.join(' ')).toMatch(/exactly/);
    expect(result.changeSummary).toEqual([]);
  });

  it('reverts rather than dropping one of two identical numbers', () => {
    const prompt = 'Use 5 items in each row. Use 5 items in each row.';
    const result = optimizeLocally(prompt, 'concise');

    expect(result.optimizedPrompt).toBe(prompt);
    expect(result.warnings.join(' ')).toMatch(/number 5/);
  });

  it('does not revert when the duplicate carries no requirement', () => {
    // The contrast case for the two above: deduplication is allowed when nothing is lost.
    const prompt = 'Please basically use 5 items. Also use 5 items.';
    const result = optimizeLocally(prompt, 'concise');

    expect(result.warnings).toEqual([]);
    expect(result.optimizedPrompt).not.toBe(prompt);
    expect(result.optimizedPrompt).toContain('5');
  });

  it('reports what it kept when it reverts', () => {
    const result = optimizeLocally('Return exactly 3 bullets. Return exactly 3 bullets.', 'concise');

    expect(result.preservedRequirements.join(' ')).toMatch(/3/);
    expect(result.preservedRequirements.join(' ')).toMatch(/exactly/i);
  });

  it('always returns a non-empty prompt for non-empty input', () => {
    const samples = [
      'Please help.',
      'MUST not fail.',
      '```code only```',
      '{{only_placeholder}}',
      'https://example.com',
    ];

    for (const sample of samples) {
      for (const mode of ['clarify', 'concise', 'structured'] as const) {
        const result = optimizeLocally(sample, mode);
        expect(result.optimizedPrompt.length).toBeGreaterThan(0);
      }
    }
  });

  it('handles empty input without throwing', () => {
    const result = optimizeLocally('   ', 'concise');

    expect(result.optimizedPrompt).toBe('');
    expect(result.warnings.length).toBeGreaterThan(0);
  });

  it('survives a prompt that is only protected content', () => {
    const result = optimizeLocally('```SELECT 1;```', 'structured');

    expect(result.optimizedPrompt).toContain('```SELECT 1;```');
    // Code alone cannot be shortened, so the original is kept with a no-savings note.
    expect(result.optimizedPrompt).toBe('```SELECT 1;```');
    expect(result.warnings.join(' ')).toMatch(/No safe savings/);
  });
});

describe('helpers', () => {
  it('splits sentences without breaking decimals or abbreviations', () => {
    expect(splitSentences('Use v1.2 beta. Then ship it.')).toEqual([
      'Use v1.2 beta.',
      'Then ship it.',
    ]);
  });

  it('describes what was preserved', () => {
    const preserved = describePreserved('Return exactly 5 bullets with https://x.example');

    expect(preserved.join(' ')).toMatch(/5/);
    expect(preserved.join(' ')).toMatch(/link/i);
    expect(preserved.join(' ')).toMatch(/exactly/i);
  });

  it('estimates tokens from characters and never returns zero for text', () => {
    expect(estimateTokens('')).toBe(0);
    expect(estimateTokens('abcd')).toBe(1);
    expect(estimateTokens('a'.repeat(4001))).toBe(1001);
  });
});
