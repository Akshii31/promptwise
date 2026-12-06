/**
 * Regression tests for the protected-span extractor.
 *
 * `protect` used to substitute pattern by pattern, so later patterns matched against the
 * sentinels that earlier patterns had already inserted. A quoted URL inside JSON became
 * the span `""<sentinel>0<sentinel>""`, which can never occur in any output — so the
 * verbatim guard failed even when the text came back byte-for-byte unchanged.
 *
 * These tests assert on counts and offsets only, never on prompt content.
 */
import { describe, expect, it } from 'vitest';
import { findLostContent, optimizeLocally } from '@/lib/rules';

/** A payload whose quoted values are dense with URLs, hashes and numeric strings. */
function makeJson(rows: number): string {
  const packages: Record<string, unknown> = {};
  for (let index = 0; index < rows; index += 1) {
    packages[`node_modules/pkg-${index}`] = {
      version: '1.0.0',
      resolved: `https://registry.npmjs.org/pkg-${index}/-/${index}.tgz`,
      integrity: `sha512-${'A'.repeat(16)}${index}=`,
      license: 'MIT',
      dependencies: { alpha: '0', beta: '1', gamma: '^2.0.0' },
    };
  }
  return JSON.stringify({ name: 'app', lockfileVersion: 3, packages }, null, 2);
}

describe('protected spans', () => {
  it('reports nothing lost when the candidate is byte-identical', () => {
    const json = makeJson(12);
    expect(findLostContent(json, json)).toEqual([]);
  });

  it('reports nothing lost for a minified copy of the same JSON', () => {
    const json = makeJson(12);
    const minified = json.replace(/\s+/g, '');
    expect(findLostContent(json, minified)).toEqual([]);
  });

  it('still catches a dropped URL in prose', () => {
    const lost = findLostContent('Fetch https://example.dev/api/v1/items now.', 'Fetch now.');
    expect(lost.some((detail) => detail.startsWith('verbatim'))).toBe(true);
  });

  it('still catches dropped quoted text in prose', () => {
    const lost = findLostContent('Say "keep this" out loud.', 'Say out loud.');
    expect(lost.some((detail) => detail.startsWith('verbatim'))).toBe(true);
  });

  it('does not treat a quoted URL as two overlapping spans', () => {
    // The old extractor produced `""<sentinel>0<sentinel>""` here; every real span must
    // exist in the source it came from.
    const source = 'Use "https://example.dev/x" exactly.';
    const lost = findLostContent(source, source);
    expect(lost).toEqual([]);
  });

  it('minifies prose plus JSON without dropping a protected detail', () => {
    const json = makeJson(20);
    const prompt = `Please review this lockfile and flag any malformed integrity hash.\n\n${json}`;
    const result = optimizeLocally(prompt, 'concise');

    expect(result.warnings.join(' ')).not.toMatch(/Kept the original|would have dropped/);
    expect(result.optimizedPrompt).toContain('"alpha":"0"');

    const start = result.optimizedPrompt.indexOf('{');
    const end = result.optimizedPrompt.lastIndexOf('}');
    const block = result.optimizedPrompt.slice(start, end + 1);
    expect(block).not.toContain('\n  ');
    expect(JSON.parse(block)).toEqual(JSON.parse(json));
  });
});
