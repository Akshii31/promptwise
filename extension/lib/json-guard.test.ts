/**
 * The JSON guard compares parsed values, not text.
 *
 * `minifyJson` rewrites a block the reader will see, so the only safe proof is "parse
 * both versions and compare what they mean". These tests exercise the shapes where a
 * text-based check would be fooled or would wrongly refuse: numbers whose spelling
 * differs after a round trip, deep nesting, and unicode.
 */
import { describe, expect, it } from 'vitest';
import { compressSegment, restorePayloads } from '@/lib/compress';

const ALL_ON = { minifyJson: true, collapseRepeatedLogs: false, dedupeBlocks: false };

function compress(text: string) {
  const result = compressSegment(text, ALL_ON, 0);
  return { ...result, text: restorePayloads(result.text, result.payloads) };
}

describe('JSON minification guard', () => {
  it('keeps numbers spelled exactly as written', () => {
    const json = '{\n  "price": 1.50,\n  "big": 1e5,\n  "neg": -0.10\n}';
    const { text } = compress(json);

    // Value comparison passes; the original spelling is preserved because only
    // whitespace is removed, never a re-serialize.
    expect(text).toContain('1.50');
    expect(text).toContain('1e5');
    expect(text).toContain('-0.10');
    expect(JSON.parse(text)).toEqual(JSON.parse(json));
  });

  it('handles nested arrays', () => {
    const json = JSON.stringify(
      { rows: [[1, [2, [3, [4]]]], { deep: [{ a: [true, null] }] }], total: 3 },
      null,
      2,
    );
    const { text } = compress(json);

    expect(text.length).toBeLessThan(json.length);
    expect(JSON.parse(text)).toEqual(JSON.parse(json));
  });

  it('keeps unicode values intact', () => {
    const json = JSON.stringify({ name: 'Zoë 東京 🚀', tags: ['naïve', '👩‍💻'] }, null, 2);
    const { text } = compress(json);

    expect(JSON.parse(text)).toEqual(JSON.parse(json));
    expect(text).toContain('🚀');
    expect(text).toContain('東京');
  });

  it('minifies a large pretty-printed payload and preserves every value', () => {
    const rows = Array.from({ length: 200 }, (_, index) => ({
      id: index,
      name: `item-${index}`,
      ratio: Number((index * 1.25).toFixed(2)),
      nested: { tags: [index % 3, index % 5], ok: index % 2 === 0 },
    }));
    const json = JSON.stringify({ rows, count: rows.length }, null, 2);
    const { text } = compress(json);

    expect(text.length).toBeLessThan(json.length);
    expect(JSON.parse(text)).toEqual(JSON.parse(json));
    // Order is preserved too, which a sort or re-serialize could break.
    expect(Object.keys(JSON.parse(text))).toEqual(['rows', 'count']);
  });

  it('leaves invalid JSON completely alone', () => {
    const broken = '{ "a": 1, "b": }';
    const { text } = compress(broken);

    expect(text).toBe(broken);
  });

  it('does not change a JSON string value that contains braces', () => {
    const json = '{\n  "tpl": "a { b } c [d]"\n}';
    const { text } = compress(json);

    expect(JSON.parse(text).tpl).toBe('a { b } c [d]');
  });

  it('preserves key order', () => {
    const json = '{\n  "z": 1,\n  "a": 2,\n  "m": 3\n}';
    const { text } = compress(json);

    expect(Object.keys(JSON.parse(text))).toEqual(['z', 'a', 'm']);
  });
});
