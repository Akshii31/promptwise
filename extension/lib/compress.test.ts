import { describe, expect, it } from 'vitest';
import { compressSegment, restorePayloads } from '@/lib/compress';
import { optimizeLocally } from '@/lib/rules';

const ALL_ON = { minifyJson: true, collapseRepeatedLogs: true, collapseRepeatedLines: true, dedupeBlocks: true, stripAnsi: true, trimTrailingWhitespace: true, collapseBlankLines: true };

/**
 * Compress and restore, so a test reads the text a user would actually see. Each
 * compressed payload now travels as its own opaque span, which is what lets the prose
 * rewrites still run around it.
 */
function compressionOf(text: string, options = ALL_ON) {
  const result = compressSegment(text, options, 0);
  return { ...result, text: restorePayloads(result.text, result.payloads) };
}

describe('JSON minification', () => {
  it('removes whitespace without changing keys, values or order', () => {
    const json = '{\n  "a": 1,\n  "b": [2, 3]\n}';
    const { text, notes } = compressionOf(json);

    expect(JSON.parse(text)).toEqual({ a: 1, b: [2, 3] });
    expect(Object.keys(JSON.parse(text))).toEqual(['a', 'b']);
    expect(notes.join(' ')).toContain('Minified pasted JSON');
  });

  it('keeps whitespace that lives inside a string', () => {
    const json = '{ "message": "hello   world" }';
    const { text } = compressionOf(json);

    expect(JSON.parse(text).message).toBe('hello   world');
  });

  it('leaves numbers byte-identical rather than reformatting them', () => {
    const json = '{ "price": 1.50, "big": 1e10 }';
    const { text } = compressionOf(json);

    // A parse/stringify round trip would turn 1.50 into 1.5 and 1e10 into 10000000000.
    expect(text).toContain('1.50');
    expect(text).toContain('1e10');
  });

  it('does not touch text that is not valid JSON', () => {
    const broken = '{ "a": 1, "b": }';
    const { text, notes } = compressionOf(broken);

    expect(text).toBe(broken);
    expect(notes.join(' ')).not.toContain('Minified');
  });

  it('does not fire when the JSON is already minified', () => {
    const json = '{"a":1}';
    const { text, notes } = compressionOf(json);

    expect(text).toBe(json);
    expect(notes.join(' ')).not.toContain('Minified');
  });

  it('can be switched off', () => {
    const json = '{ "a": 1 }';
    const { text } = compressionOf(json, { ...ALL_ON, minifyJson: false });

    expect(text).toBe(json);
  });
});

describe('repeated log line collapsing', () => {
  const lines = [
    '2024-01-01T10:00:00Z WARN retrying upload',
    '2024-01-01T10:00:01Z WARN retrying upload',
    '2024-01-01T10:00:02Z WARN retrying upload',
    '2024-01-01T10:00:03Z INFO done',
  ].join('\n');

  it('collapses a run and keeps the first and last timestamps', () => {
    const { text } = compressionOf(lines);
    const out = text.split('\n');

    expect(out).toHaveLength(2);
    expect(out[0]).toContain('2024-01-01T10:00:00Z');
    expect(out[0]).toContain('(repeated 3 times');
    expect(out[0]).toContain('2024-01-01T10:00:02Z');
    expect(out[1]).toContain('INFO done');
  });

  it('leaves a run of only two lines alone', () => {
    const two = lines.split('\n').slice(0, 2).join('\n');
    const { text } = compressionOf(two);

    expect(text).toBe(two);
  });

  /**
   * "Identical" means byte-for-byte equal *after removing only the leading timestamp*.
   * Each case below differs in something other than the timestamp, so none may collapse.
   */
  it('does not merge lines whose bodies differ', () => {
    const different = [
      '2024-01-01T10:00:00Z WARN retrying upload',
      '2024-01-01T10:00:01Z WARN retrying download',
    ].join('\n');
    const { text } = compressionOf(different);

    expect(text).toBe(different);
  });

  it('does not fire when only the log level differs', () => {
    const text = [
      '2024-01-01T10:00:00Z WARN retrying upload',
      '2024-01-01T10:00:01Z ERROR retrying upload',
      '2024-01-01T10:00:02Z WARN retrying upload',
    ].join('\n');

    expect(compressionOf(text).text).toBe(text);
  });

  it('does not fire when the attempt number, request id or tenant differs', () => {
    const cases = [
      [
        '2024-01-01T10:00:00Z WARN retrying upload attempt=1',
        '2024-01-01T10:00:01Z WARN retrying upload attempt=2',
        '2024-01-01T10:00:02Z WARN retrying upload attempt=1',
      ],
      [
        '2024-01-01T10:00:00Z GET /a req=abc',
        '2024-01-01T10:00:01Z GET /a req=def',
        '2024-01-01T10:00:02Z GET /a req=abc',
      ],
      [
        '2024-01-01T10:00:00Z upload tenant-1',
        '2024-01-01T10:00:01Z upload tenant-2',
        '2024-01-01T10:00:02Z upload tenant-1',
      ],
    ];

    for (const lines of cases) {
      const text = lines.join('\n');
      expect(compressionOf(text).text).toBe(text);
    }
  });

  it('does not fire when interior whitespace differs', () => {
    const text = [
      '2024-01-01T10:00:00Z WARN  retrying upload',
      '2024-01-01T10:00:01Z WARN retrying upload',
      '2024-01-01T10:00:02Z WARN retrying upload',
    ].join('\n');

    expect(compressionOf(text).text).toBe(text);
  });

  it('does not fire when a line has no leading timestamp', () => {
    const text = [
      '2024-01-01T10:00:00Z WARN retrying upload',
      'WARN retrying upload',
      '2024-01-01T10:00:02Z WARN retrying upload',
    ].join('\n');

    expect(compressionOf(text).text).toBe(text);
  });

  it('collapses a run whose timestamps use different formats but the same body', () => {
    // The timestamp itself is not part of the comparison, so the format may vary.
    const { text } = compressionOf(
      [
        '2024-01-01 10:00:00,100 WARN retrying upload',
        '2024-01-01 10:00:01,200 WARN retrying upload',
        '2024-01-01 10:00:02,300 WARN retrying upload',
      ].join('\n'),
    );

    expect(text).toContain('(repeated 3 times');
    expect(text).toContain('2024-01-01 10:00:02,300');
  });

  it('can be switched off', () => {
    const { text } = compressionOf(lines, { ...ALL_ON, collapseRepeatedLogs: false });

    expect(text).toBe(lines);
  });
});

describe('duplicate block removal', () => {
  const block =
    'Please review the attached deployment checklist carefully and note any ' +
    'step that is missing before the release goes out.';

  it('keeps one copy and leaves a marker', () => {
    const text = `${block}\n\n${block}`;
    const { text: out, notes } = compressionOf(text);

    expect(out).toContain(block);
    expect(out).toContain('repeated verbatim');
    expect(out.length).toBeLessThan(text.length);
    expect(notes.join(' ')).toContain('duplicated block');
  });

  it('leaves short repeated lines alone', () => {
    const short = 'ok\n\nok';
    const { text } = compressionOf(short);

    expect(text).toBe(short);
  });

  it('leaves near-duplicates alone', () => {
    const text = `${block}\n\n${block} Thanks!`;
    const { text: out } = compressionOf(text);

    expect(out).toBe(text);
  });

  it('can be switched off', () => {
    const text = `${block}\n\n${block}`;
    const { text: out } = compressionOf(text, { ...ALL_ON, dedupeBlocks: false });

    expect(out).toBe(text);
  });
});

describe('what compression must never touch', () => {
  it('never minifies inside a fenced code block', () => {
    const code = '```json\n{\n  "a": 1\n}\n```';
    const { optimizedPrompt } = optimizeLocally(`Explain this:\n${code}`, 'concise');

    expect(optimizedPrompt).toContain('```json\n{\n  "a": 1\n}\n```');
  });

  it('keeps quoted text, numbers and negations intact', () => {
    const prompt =
      'Please deploy to https://api.example.com and set retries to 5. ' +
      'You must never print the token `sk-live-abc`.';
    const { optimizedPrompt } = optimizeLocally(prompt, 'concise');

    expect(optimizedPrompt).toContain('https://api.example.com');
    expect(optimizedPrompt).toContain('5');
    expect(optimizedPrompt).toContain('never');
    expect(optimizedPrompt).toContain('`sk-live-abc`');
  });

  it('shows the compression in the summary the user reviews', () => {
    const json = '{\n  "a": 1\n}';
    const { changeSummary } = optimizeLocally(`Summarize this JSON:\n${json}`, 'concise');

    expect(changeSummary.join(' ')).toContain('Minified pasted JSON');
  });

  it('reports no compression notes when nothing was compressible', () => {
    const { changeSummary } = optimizeLocally('Write a short poem about the sea.', 'concise');

    expect(changeSummary.join(' ')).not.toContain('Minified');
    expect(changeSummary.join(' ')).not.toContain('Collapsed');
    expect(changeSummary.join(' ')).not.toContain('duplicated block');
  });
});

describe('ANSI escape code stripping', () => {
  it('strips ANSI color codes', () => {
    const text = '\x1b[31mRed text\x1b[0m';
    const { text: out, notes } = compressionOf(text);
    expect(out).toBe('Red text');
    expect(notes.join(' ')).toContain('Stripped ANSI');
  });

  it('strips multiple ANSI sequences', () => {
    const text = '\x1b[32mGreen\x1b[0m \x1b[34mBlue\x1b[0m';
    const { text: out } = compressionOf(text);
    expect(out).toBe('Green Blue');
  });

  it('does not strip numbers or negations', () => {
    const text = 'There are 5 items, never remove them';
    const { text: out } = compressionOf(text);
    expect(out).toBe(text);
  });

  it('does not fire when no ANSI codes present', () => {
    const text = 'Plain text without codes';
    const { text: out, notes } = compressionOf(text);
    expect(out).toBe(text);
    expect(notes.join(' ')).not.toContain('Stripped ANSI');
  });

  it('can be switched off', () => {
    const text = '\x1b[31mRed\x1b[0m';
    const { text: out } = compressionOf(text, { ...ALL_ON, stripAnsi: false });
    expect(out).toBe(text);
  });
});

describe('trailing whitespace trimming', () => {
  it('trims trailing spaces from each line but preserves segment final newline', () => {
    const text = 'Hello   \nWorld  \n';
    const { text: out, notes } = compressionOf(text);
    expect(out).toBe('Hello\nWorld\n');
    expect(notes.join(' ')).toContain('Trimmed trailing whitespace');
  });

  it('does not trim leading spaces', () => {
    const text = '  Hello\n  World';
    const { text: out } = compressionOf(text);
    expect(out).toBe(text);
  });

  it('does not fire when no trailing whitespace', () => {
    const text = 'Hello\nWorld';
    const { text: out, notes } = compressionOf(text);
    expect(out).toBe(text);
    expect(notes.join(' ')).not.toContain('Trimmed trailing whitespace');
  });

  it('can be switched off', () => {
    const text = 'Hello   \nWorld  ';
    const { text: out } = compressionOf(text, { ...ALL_ON, trimTrailingWhitespace: false });
    expect(out).toBe(text);
  });
});

describe('blank line collapsing', () => {
  it('collapses 3+ blank lines to 1', () => {
    const text = 'A\n\n\n\nB';
    const { text: out, notes } = compressionOf(text);
    expect(out).toBe('A\n\nB');
    expect(notes.join(' ')).toContain('Collapsed runs of 3+ blank lines');
  });

  it('leaves 1-2 blank lines alone', () => {
    const text = 'A\n\nB\n\nC';
    const { text: out } = compressionOf(text);
    // 1 blank line between A and B stays, 2 blank lines between B and C stays (but 2 < 3 so stays)
    expect(out).toBe(text);
  });

  it('does not fire when no 3+ blank lines', () => {
    const text = 'A\n\nB';
    const { text: out, notes } = compressionOf(text);
    expect(out).toBe(text);
    expect(notes.join(' ')).not.toContain('Collapsed runs of 3+ blank lines');
  });

  it('can be switched off', () => {
    const text = 'A\n\n\n\nB';
    const { text: out } = compressionOf(text, { ...ALL_ON, collapseBlankLines: false });
    expect(out).toBe(text);
  });
});

describe('log-run collapse with blank lines between', () => {
  it('collapses identical lines separated only by blank lines', () => {
    const text = [
      '2024-01-01T10:00:00Z WARN retrying upload',
      '',
      '2024-01-01T10:00:01Z WARN retrying upload',
      '',
      '2024-01-01T10:00:02Z WARN retrying upload',
    ].join('\n');
    const { text: out } = compressionOf(text);
    expect(out).toContain('(repeated 3 times');
  });

  it('keeps first and last timestamps', () => {
    const text = [
      '2024-01-01T10:00:00Z WARN retrying upload',
      '',
      '2024-01-01T10:00:01Z WARN retrying upload',
      '',
      '2024-01-01T10:00:02Z WARN retrying upload',
    ].join('\n');
    const { text: out } = compressionOf(text);
    expect(out).toContain('2024-01-01T10:00:00Z');
    expect(out).toContain('2024-01-01T10:00:02Z');
  });

  it('does not collapse when lines differ', () => {
    const text = [
      '2024-01-01T10:00:00Z WARN retrying upload',
      '',
      '2024-01-01T10:00:01Z WARN retrying download',
      '',
      '2024-01-01T10:00:02Z WARN retrying upload',
    ].join('\n');
    const { text: out } = compressionOf(text);
    // Should not collapse because bodies differ
    expect(out).not.toContain('(repeated');
  });
});

describe('regression: formatting rules', () => {
  it('keeps the final newline so a following fence stays on its own line', () => {
    const { text: out } = compressionOf('intro text   \n', ALL_ON);
    expect(out).toBe('intro text\n');
  });

  it('keeps the indentation of the line after a blank run', () => {
    const { text: out } = compressionOf('a\n\n\n\n    b', ALL_ON);
    expect(out).toBe('a\n\n    b');
  });
});

describe('repeated identical lines without timestamps', () => {
  const line = '> components/Foo.test.tsx [queued]';

  it('collapses identical lines separated by blank lines', () => {
    const text = [line, '', line, '', line, '', line, 'done'].join('\n');
    const { text: out, notes } = compressionOf(text, ALL_ON);
    expect(out).toContain(`${line} (repeated 4 times)`);
    expect(out).toContain('done');
    expect(out.length).toBeLessThan(text.length);
    expect(notes.join(' ')).toContain('repeated identical line');
  });

  it('does not collapse only two repeats', () => {
    const text = [line, line, 'something else here'].join('\n');
    expect(compressionOf(text, ALL_ON).text).toBe(text);
  });

  it('does not collapse short lines like a closing brace', () => {
    const text = ['}', '}', '}', '}'].join('\n');
    expect(compressionOf(text, ALL_ON).text).toBe(text);
  });

  it('does not collapse lines that differ', () => {
    const text = [`${line} a`, `${line} b`, `${line} c`].join('\n');
    expect(compressionOf(text, ALL_ON).text).toBe(text);
  });

  it('can be switched off', () => {
    const text = [line, '', line, '', line, '', line].join('\n');
    const { text: out } = compressionOf(text, { ...ALL_ON, collapseRepeatedLines: false });
    expect(out).toBe(text);
  });

  it('never collapses inside a fenced code block', () => {
    const fenced = '```\n' + [line, line, line, line].join('\n') + '\n```';
    const { optimizedPrompt } = optimizeLocally(`Run this:\n${fenced}\n`, 'concise');
    expect(optimizedPrompt).toContain(fenced);
  });
});
