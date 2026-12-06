/**
 * Safety of the lost-content check *after compression*.
 *
 * Part B removes duplicated blocks, which necessarily removes one copy of whatever the
 * block contains. That makes the guard easier to fool: a rewrite could ride along with
 * the deduplication and quietly drop a number, a negation, a URL or fenced code. These
 * tests pin the rule that compression may remove copies and nothing else — if anything
 * else changes, the whole prompt comes back untouched.
 *
 * Two levels are covered, because they fail differently:
 *  - `optimizeLocally`: a real rewrite that drops content must revert the entire prompt.
 *  - `findLostContent`: the guard itself, handed the post-compression baseline that the
 *    engine actually compares against.
 */
import { describe, expect, it } from 'vitest';
import { compressSegment, restorePayloads } from '@/lib/compress';
import { findLostContent, optimizeLocally } from '@/lib/rules';

const BLOCK =
  'Please review the deployment checklist carefully and confirm every step is present ' +
  'before the release goes out to production.';

/** The duplicated block twice, so `dedupeBlocks` has something to remove. */
const DUPED = `${BLOCK}\n\n${BLOCK}`;

/** The text the engine compares a rewrite against: original with payloads compressed. */
function baselineOf(prompt: string): string {
  const compressed = compressSegment(prompt, {}, 0);
  return restorePayloads(compressed.text, compressed.payloads).trim();
}

describe('the guard reverts when content changes alongside duplicate removal', () => {
  it('reverts the whole prompt when a number elsewhere would be dropped', () => {
    // Three identical sentences so sentence dedupe removes copies and drops "250". The
    // duplicated block is removable too, so both rules are in play at once.
    const prompt = `${DUPED}\n\nSet the batch size to 250. Set the batch size to 250. Set the batch size to 250.`;

    // Prove the block really is removed by compression, so this is not a vacuous test.
    expect(baselineOf(prompt)).toContain('repeated verbatim');
    expect(baselineOf(prompt)).not.toContain(`${BLOCK}\n\n${BLOCK}`);

    const result = optimizeLocally(prompt, 'concise');
    expect(result.optimizedPrompt).toBe(prompt.trim());
    expect(result.changeSummary).toEqual([]);
    expect(result.warnings.join(' ')).toMatch(/number 250/);
  });

  it('reverts the whole prompt when a negation elsewhere would be dropped', () => {
    const prompt = `${DUPED}\n\nNever touch the production database. Never touch the production database. Never touch the production database.`;

    expect(baselineOf(prompt)).toContain('repeated verbatim');

    const result = optimizeLocally(prompt, 'concise');
    expect(result.optimizedPrompt).toBe(prompt.trim());
    expect(result.changeSummary).toEqual([]);
    expect(result.warnings.join(' ')).toMatch(/constraint "never"/);
  });

  it('does not let a removed block hide a dropped number', () => {
    // The combined case, stated plainly: one block is removed and one number is altered.
    // If the guard compared against the raw original it could still pass here, so assert
    // on the guard directly with the post-compression baseline too.
    const prompt = `${DUPED}\n\nSet the batch size to 250. Set the batch size to 250. Set the batch size to 250.`;
    const baseline = baselineOf(prompt);
    const altered = baseline.replace(/Set the batch size to 250\./, 'Set the batch size to 200.');

    expect(baseline).toContain('repeated verbatim');
    expect(findLostContent(baseline, altered)).toContain('number 250');
    expect(optimizeLocally(prompt, 'concise').optimizedPrompt).toBe(prompt.trim());
  });

  it('reverts the whole prompt when a URL would be dropped', () => {
    // URLs are shielded before the rewrite, so the guard is what has to catch this.
    const prompt = `${DUPED}\n\nCheck https://status.example.com/incidents before you start.`;
    const baseline = baselineOf(prompt);
    const altered = baseline.replace('https://status.example.com/incidents', '');

    expect(baseline).toContain('repeated verbatim');
    expect(findLostContent(baseline, altered)).toContain(
      'verbatim "https://status.example.com/incidents"',
    );
  });

  it('reverts the whole prompt when fenced code would be altered', () => {
    const fence = '```js\nconst retries = 3;\nawait upload();\n```';
    const prompt = `${DUPED}\n\n${fence}`;
    const baseline = baselineOf(prompt);
    const altered = baseline.replace('const retries = 3;', 'const retries = 9;');

    // The fence itself is kept by compression, so a change can only come from a broken
    // shield; the guard must still refuse it.
    expect(baseline).toContain('const retries = 3;');
    expect(findLostContent(baseline, altered)).toContain('number 3');
    expect(findLostContent(baseline, altered).join(' ')).toMatch(/verbatim/);
  });

  it('still succeeds when the same block is removed and nothing else changes', () => {
    // The contrast case. Removing a block and keeping every number is a genuine success,
    // so the failures above are not simply "everything reverts".
    const result = optimizeLocally(`${DUPED}\n\nSet the batch size to 250.`, 'concise');

    expect(result.warnings).toEqual([]);
    expect(result.changeSummary.join(' ')).toContain('duplicated block');
    expect(result.optimizedPrompt).toContain('250');
    expect(result.optimizedPrompt).toContain('repeated verbatim');
  });
});

describe('what the lost-content check actually compares', () => {
  it('flags a number that changes value, not just a missing one', () => {
    expect(findLostContent('Return exactly 5 items.', 'Return several items.')).toContain(
      'number 5',
    );
    expect(findLostContent('Retry 3 times.', 'Retry 4 times.')).toContain('number 3');
  });

  it('flags a dropped negation', () => {
    expect(findLostContent('Never delete the log.', 'Delete the log.')).toContain(
      'constraint "never"',
    );
  });

  it('flags fenced code that is edited', () => {
    const lost = findLostContent('```js\nconst a = 1;\n```', '```js\nconst a = 2;\n```');
    expect(lost.join(' ')).toMatch(/verbatim/);
  });
});
