import re

with open('extension/lib/compress.test.ts', 'r') as f:
    code = f.read()

# 1. Add collapseRepeatedLines to ALL_ON
old_all_on = "const ALL_ON = { minifyJson: true, collapseRepeatedLogs: true, dedupeBlocks: true, stripAnsi: true, trimTrailingWhitespace: true, collapseBlankLines: true };\n"
new_all_on = "const ALL_ON = { minifyJson: true, collapseRepeatedLogs: true, collapseRepeatedLines: true, dedupeBlocks: true, stripAnsi: true, trimTrailingWhitespace: true, collapseBlankLines: true };\n"
code = code.replace(old_all_on, new_all_on)
print("Step 1 done")

# 2. Add regression tests after compressionOf function
compression_of_end = "function compressionOf(text: string, options = ALL_ON) {\n  const result = compressSegment(text, options, 0);\n  return { ...result, text: restorePayloads(result.text, result.payloads) };\n}\n"
regression_tests = """
describe('regression: fenced code preservation', () => {
  it('keeps intro text and fenced code blocks intact', () => {
    const code = 'intro text\n```js\ncode\n```';\n    const { text } = compressionOf(code);
    expect(text).toContain('intro text\n```js');
  });

  it('preserves four-space indentation for indented lines', () => {
    const text = 'a\n\n\n    b';\n    const { text: out } = compressionOf(text);
    expect(out).toBe('a\n\n    b');
  });
});\n"""
if compression_of_end in code:
    code = code.replace(compression_of_end, compression_of_end + regression_tests)
print("Step 2 done")

# 3. Add collapse repeated lines describe block between regression and JSON minification
new_describe = ''

describe('collapse repeated lines', () => {
  it('collapses 3+ identical lines separated by blank lines', () => {
    const lines = ['❯ components/Foo.test.tsx [queued]', '', '❯ components/Foo.test.tsx [queued]', '', '❯ components/Foo.test.tsx [queued]'].join('\n');
    const { text: out } = compressionOf(lines);
    expect(out).toContain('(repeated 3 times');
    expect(out.length).toBeLessThan(lines.length);
  });

  it('does not collapse only 2 identical lines', () => {
    const two = '❯ components/Foo.test.tsx [queued]\n❯ components/Foo.test.tsx [queued]'.replace('[queued]', '[queued]');
    const { text } = compressionOf(two);
    expect(text).toBe(two);
  });

  it('does not collapse short lines', () => {
    const text = '}\n}'.repeat(2);
    const { text: out } = compressionOf(text);
    expect(out).toBe(text);
  });

  it('does not collapse differing lines', () => {
    const lines = ['❯ components/Foo.test.tsx [queued]', '', '❯ components/Bar.test.tsx [queued]'].join('\n');
    const { text } = compressionOf(lines);
    expect(text).toBe(lines);
  });

  it('does not collapse a run inside a fenced code block', () => {
    const code = '```js\n❯ components/Foo.test.tsx [queued]\n❯ components/Foo.test.tsx [queued]\n❯ components/Foo.test.tsx [queued]\n```';
    const { optimizedPrompt } = optimizeLocally(`Explain this:\n${code}`, 'concise');
    expect(optimizedPrompt).toContain('```js\n❯ components/Foo.test.tsx [queued]\n❯ components/Foo.test.tsx [queued]\n❯ components/Foo.test.tsx [queued]\n```');
  });

  it('rule off leaves text unchanged', () => {
    const lines = ['❯ components/Foo.test.tsx [queued]', '', '❯ components/Foo.test.tsx [queued]', '', '❯ components/Foo.test.tsx [queued]'].join('\n');
    const { text } = compressionOf(lines, { collapseRepeatedLines: false });
    expect(text).toBe(lines);
  });
});'

# Find describe('JSON minification' and insert before it
json_min_pattern = "describe('JSON minification', () => {"
match = re.search(json_min_pattern, code)
if match:
    insert_pos = match.start()
    before = code[:insert_pos]
    code = before + new_describe + '\n\n' + code[insert_pos:]
print("Step 3 done")

with open('extension/lib/compress.test.ts', 'w') as f:
    f.write(code)

print('Done patching')