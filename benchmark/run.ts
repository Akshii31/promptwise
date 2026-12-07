#!/usr/bin/env node
/**
 * Token-savings benchmark for the offline rule engine.
 *
 * Every count here comes from the **real local tokenizer**: `tiktoken` with the
 * `o200k_base` encoding (the gpt-4o-mini family), the same one the backend uses for
 * estimates. It is not a characters-per-token heuristic. If `tiktoken` cannot be
 * loaded the run fails rather than quietly reporting worse numbers.
 *
 * No network. Nothing calls the cloud endpoint or an LLM; only `extension/lib/rules.ts`
 * runs, and the tokenizer runs locally through `benchmark/tokenize.py`.
 *
 * Exits non-zero if any prompt lost a protected detail, so the run can gate a build.
 */

import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { optimizeLocally } from '../extension/lib/rules.ts';
import { compressSegment, restorePayloads } from '../extension/lib/compress.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const SHORT_PROMPTS = resolve(HERE, 'prompts.jsonl');
const LONG_PROMPTS = resolve(HERE, 'long_prompts.jsonl');

const CATEGORY_ORDER = ['plain', 'code', 'json_logs', 'quoted_numbers_negations', 'long_payload'];

/** The engine's shield patterns, duplicated so this check is independent. */
const PROTECTED_PATTERNS = [
  /```[\s\S]*?```/g,
  /`[^`\n]+`/g,
  /https?:\/\/[^\s<>"')\]]+/g,
  /\b[\w.+-]+@[\w-]+\.[\w.-]+\b/g,
  /\{\{[\s\S]*?\}\}/g,
  /"([^"\\\n]|\\.)*"/g,
];

function protectedSpans(text: string): string[] {
  const spans: string[] = [];
  let working = text;
  for (const pattern of PROTECTED_PATTERNS) {
    working = working.replace(pattern, (match) => {
      spans.push(match);
      return ' ';
    });
  }
  return spans;
}

/**
 * Protected details must survive.
 *
 * Compression is allowed to remove *copies*, never content: a deduplicated block keeps
 * one verbatim copy, a collapsed log run keeps its first and last timestamp, and JSON
 * keeps every key, value and number. So this check asks:
 *
 *  1. every distinct numeric literal still appears at least once (timestamps excluded,
 *     because collapsing a run removes the middle ones on purpose);
 *  2. every quoted string, URL, email and fenced block still appears, with a fenced
 *     JSON payload allowed to lose only whitespace and a log block allowed to collapse;
 *  3. every collapsed timestamp run still has its first and last stamp;
 *  4. every content word in the prose survives, apart from the filler the engine is
 *     documented to remove.
 *
 * Counting *occurrences* would fail on exactly the duplicate removal the rules are meant
 * to do, so distinct values are compared instead.
 */
function protectedDetailsIntact(before: string, after: string): { ok: boolean; reason?: string } {
  const withoutStamps = (text: string) =>
    text.replace(/\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?/g, ' ');
  const distinctNumbers = (text: string) =>
    new Set(withoutStamps(text).match(/\d+(?:[.,]\d+)*%?/g) ?? []);
  const afterNumbers = distinctNumbers(after);
  for (const value of distinctNumbers(before)) {
    if (!afterNumbers.has(value)) return { ok: false, reason: `number ${value} lost` };
  }

  for (const span of protectedSpans(before)) {
    if (after.includes(span)) continue;

    // A JSON payload is allowed to change only by losing whitespace.
    if (span.trimStart().startsWith('{') || span.trimStart().startsWith('[')) {
      const minified = stripJsonWhitespace(span);
      if (after.includes(minified)) continue;
      try {
        if (JSON.stringify(JSON.parse(span)) === JSON.stringify(JSON.parse(minified))) continue;
      } catch {
        // fall through to the failure below
      }
      return { ok: false, reason: 'JSON payload changed beyond whitespace' };
    }

    // A fenced block may have had JSON minified or log lines collapsed inside it.
    if (span.startsWith('```')) {
      const body = span.replace(/^```[a-z]*\n?/i, '').replace(/\n?```$/, '');
      if (after.includes(stripJsonWhitespace(body))) continue;
      if (logBodiesPreserved(body, after)) continue;
      return { ok: false, reason: 'fenced block lost content' };
    }

    // A quoted string must survive verbatim; it is never compressible.
    return { ok: false, reason: 'quoted string changed' };
  }

  // Collapsed runs must still show the first and the last timestamp.
  const run = logRunCheck(before, after);
  if (!run.ok) return run;

  const missingWord = firstMissingContentWord(before, after);
  if (missingWord) return { ok: false, reason: `content word "${missingWord}" lost` };

  return { ok: true };
}

/** Filler the engine removes by design; every other word must survive verbatim. */
const REMOVABLE = new Set([
  'please', 'kindly', 'basically', 'actually', 'just', 'simply',
  'in', 'order', 'due', 'fact', 'point', 'time', 'event', 'large', 'number', 'also',
  'what', 'would', 'like', 'you', 'to', 'do', 'is', 'hi', 'hello', 'hey', 'there',
  'and', 'the', 'a', 'an', 'that', 'of', 'at', 'this',
]);

/** The first word from the prompt that vanished, ignoring filler and compression. */
function firstMissingContentWord(before: string, after: string): string | null {
  const words = (text: string) =>
    withoutPayloadNoise(text).toLowerCase().match(/[a-z]{3,}/g) ?? [];
  const remaining = new Set(words(after));
  for (const word of words(before)) {
    if (REMOVABLE.has(word)) continue;
    if (!remaining.has(word)) return word;
  }
  return null;
}

/**
 * Strip the parts that are *supposed* to change so the word check does not read their
 * internal vocabulary as prose: fenced blocks (minified/collapsed), JSON bodies, and
 * timestamped log lines (whose middle lines are collapsed away).
 */
function withoutPayloadNoise(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/\{[\s\S]*?\}/g, ' ')
    .replace(/^\s*\[?\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}[^\n]*$/gm, ' ');
}

const STAMP = /^\s*\[?(\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?)\]?/;

/** For every run of timestamped lines, the first and last stamp must both survive. */
function logRunCheck(before: string, after: string): { ok: boolean; reason?: string } {
  const lines = before.split('\n');
  let index = 0;
  while (index < lines.length) {
    const first = STAMP.exec(lines[index]!);
    if (!first) {
      index += 1;
      continue;
    }
    let end = index;
    let last = first[1]!;
    while (end + 1 < lines.length) {
      const next = STAMP.exec(lines[end + 1]!);
      if (!next) break;
      end += 1;
      last = next[1]!;
    }
    if (end > index) {
      if (!after.includes(first[1]!)) return { ok: false, reason: `first timestamp ${first[1]} lost` };
      if (!after.includes(last)) return { ok: false, reason: `last timestamp ${last} lost` };
    }
    index = end + 1;
  }
  return { ok: true };
}


function stripJsonWhitespace(source: string): string {
  let result = '';
  let inString = false;
  let escaped = false;
  for (const char of source) {
    if (inString) {
      result += char;
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') {
      inString = true;
      result += char;
      continue;
    }
    if (char === ' ' || char === '\t' || char === '\n' || char === '\r') continue;
    result += char;
  }
  return result;
}

/** Every non-timestamp line body from a log block still appears in the output. */
function logBodiesPreserved(block: string, after: string): boolean {
  const bodies = new Set<string>();
  for (const line of block.split('\n')) {
    const body = line.replace(/^\s*\[?\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}[^\s\]]*\]?\s*/, '');
    if (body.trim()) bodies.add(body.trim());
  }
  if (bodies.size === 0) return true;
  return [...bodies].every((body) => after.includes(body));
}

interface PromptEntry {
  id: string;
  category: string;
  prompt: string;
}

function loadPrompts(path: string): PromptEntry[] {
  const lines = readFileSync(path, 'utf8').split('\n').filter((line) => line.trim());
  return lines.map((line, index) => {
    let parsed: PromptEntry;
    try {
      parsed = JSON.parse(line) as PromptEntry;
    } catch {
      throw new Error(`${path} line ${index + 1} is not valid JSON`);
    }
    for (const key of ['id', 'category', 'prompt'] as const) {
      if (typeof parsed[key] !== 'string' || !parsed[key].trim()) {
        throw new Error(`${path} line ${index + 1} is missing "${key}"`);
      }
    }
    return parsed;
  });
}

/**
 * Interpreter candidates, in order: Unix name, then the Windows `python`, then the
 * Windows launcher. Tried in sequence so no copied `python.exe` is needed and the same
 * script works on macOS, Linux and Windows.
 */
const PYTHON_CANDIDATES: readonly (readonly string[])[] = [
  ['python3'],
  ['python'],
  ['py', '-3'],
];

/** Real token counts from tiktoken, via one Python process for the whole run. */
function tokenize(items: { id: string; text: string }[]): Map<string, number> {
  const script = resolve(HERE, 'tokenize.py');
  const input = items.map((item) => JSON.stringify(item)).join('\n');

  let lastError = '';
  for (const [command, ...args] of PYTHON_CANDIDATES) {
    const result = spawnSync(command, [...args, script], {
      input,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    });

    // ENOENT means this interpreter is not on PATH; try the next candidate.
    if (result.error) {
      lastError = `${command}: ${result.error.message}`;
      continue;
    }
    if (result.status !== 0) {
      throw new Error(`tokenizer failed (${command}): ${(result.stderr || '').trim()}`);
    }

    const parsed = JSON.parse(result.stdout) as { id: string; tokens: number }[];
    return new Map(parsed.map((row) => [row.id, row.tokens]));
  }

  throw new Error(
    `could not run the tokenizer with python3, python or py -3. Last error: ${lastError}. ` +
      'The benchmark needs Python 3 with tiktoken installed (see benchmark/README.md).',
  );
}

function percentSaved(before: number, after: number): number {
  if (before <= 0) return 0;
  return Math.round(((before - after) / before) * 1000) / 10;
}

/** `node benchmark/run.ts --file <path>`: summarise one local file, by default. */
function runSingleFile(path: string, explain: boolean): number {
  const absolute = resolve(process.cwd(), path);
  let text: string;
  try {
    text = readFileSync(absolute, 'utf8');
  } catch {
    // Deliberately no path echo: nothing about the file's contents or location is
    // printed beyond what the user already typed.
    console.error('Could not read that file. Pass a path to a readable text file.');
    return 2;
  }

  if (!text.trim()) {
    console.error('That file is empty; there is nothing to benchmark.');
    return 2;
  }

  const outcome = optimizeLocally(text, 'concise');
  const counts = tokenize([
    { id: 'before', text },
    { id: 'after', text: outcome.optimizedPrompt },
  ]);

  const before = counts.get('before')!;
  const after = counts.get('after')!;
  const saved = before - after;
  const pct = percentSaved(before, after);

  // Headline token counts
  console.log(`tokens before:  ${before}`);
  console.log(`tokens after:   ${after}`);
  console.log(`tokens saved:   ${saved}`);
  console.log(`percent saved:  ${pct}%`);

  if (explain) {
    // Show per-rule breakdown: each compression rule's token savings when tested alone
    const ALL_OFF = { minifyJson: false, collapseRepeatedLogs: false, dedupeBlocks: false, stripAnsi: false, trimTrailingWhitespace: false, collapseBlankLines: false };
    const COMPRESSION_RULES = [
      { key: 'minifyJson', label: 'JSON minify' },
      { key: 'collapseRepeatedLogs', label: 'log-run collapse' },
      { key: 'dedupeBlocks', label: 'duplicate-block removal' },
      { key: 'stripAnsi', label: 'ANSI strip' },
      { key: 'trimTrailingWhitespace', label: 'trailing whitespace trim' },
      { key: 'collapseBlankLines', label: 'blank line collapse' },
    ] as const;

    // Baseline: tokens with NO compression rules at all (prose only)
    const baselineOutcome = optimizeLocally(text, 'concise', ALL_OFF);
    const baselineCounts = tokenize([
      { id: 'before', text },
      { id: 'after', text: baselineOutcome.optimizedPrompt },
    ]);
    const baselineBefore = baselineCounts.get('before')!;
    const baselineAfter = baselineCounts.get('after')!;
    const baselineSaved = baselineBefore - baselineAfter;

    console.log('\nPer-rule breakdown:');
    for (const rule of COMPRESSION_RULES) {
      // Test this rule alone, all others off
      const ruleOutcome = optimizeLocally(text, 'concise', { ...ALL_OFF, [rule.key]: true });
      const ruleCounts = tokenize([
        { id: 'before', text },
        { id: 'after', text: ruleOutcome.optimizedPrompt },
      ]);
      const ruleBefore = ruleCounts.get('before')!;
      const ruleAfter = ruleCounts.get('after')!;
      const ruleSaved = baselineAfter - ruleAfter;  // tokens this rule saves vs baseline
      // (positive means rule reduces tokens further from the baseline)

      // Candidate lines seen (non-empty lines)
      const lineCount = (text.match(/^[^\n\r]+$/gm) ?? []).length;

      // Why it didn't fire: if ruleSaved <= 0, explain why
      let why: string;
      if (ruleSaved <= 0) {
        why = 'no applicable content';
        if (rule.key === 'minifyJson') {
          why = 'no parseable JSON found';
        } else if (rule.key === 'collapseRepeatedLogs') {
          why = 'no repeated log runs of 3+';
        } else if (rule.key === 'dedupeBlocks') {
          why = 'no duplicated blocks (80+ chars)';
        }
      } else {
        why = 'fired (saved tokens)';
      }
      console.log(`  ${rule.label}: ${ruleSaved} tokens saved, ~${lineCount} candidate lines, why: ${why}`);
    }
    // Show prose rewrite savings (filler removal, greetings, etc.)
    console.log(`  prose rewrites: ${baselineSaved} tokens saved`);
  }

  // File mode prints no content and writes nothing; it only reads the one file.
  return 0;
}

function main() {
  const prompts = [...loadPrompts(SHORT_PROMPTS), ...loadPrompts(LONG_PROMPTS)];

  const optimized = prompts.map((entry) => {
    // Concise is the default mode and the one the token claim is about.
    const outcome = optimizeLocally(entry.prompt, 'concise');
    return { entry, outcome };
  });

  // One tokenizer call for every before/after pair.
  const pairs = optimized.flatMap(({ entry, outcome }) => [
    { id: `${entry.id}:before`, text: entry.prompt },
    { id: `${entry.id}:after`, text: outcome.optimizedPrompt },
  ]);
  const counts = tokenize(pairs);

  const rows = optimized.map(({ entry, outcome }) => {
    const before = counts.get(`${entry.id}:before`)!;
    const after = counts.get(`${entry.id}:after`)!;
    const check = protectedDetailsIntact(entry.prompt, outcome.optimizedPrompt);
    return {
      id: entry.id,
      category: entry.category,
      before,
      after,
      savedTokens: before - after,
      savedPercent: percentSaved(before, after),
      intact: check.ok,
      reason: check.reason,
      reverted: outcome.optimizedPrompt === entry.prompt.trim(),
      rules: outcome.changeSummary,
    };
  });

  // Exact per-rule attribution: compress with every payload rule off to get the prose
  // baseline, then with exactly one rule on. The token difference against the baseline
  // is what that rule alone contributed, so overlapping rules cannot inflate each other.
  const COMPRESSION_RULES = [
    { key: 'minifyJson', label: 'JSON minify' },
    { key: 'collapseRepeatedLogs', label: 'log-run collapse' },
    { key: 'dedupeBlocks', label: 'duplicate-block removal' },
    { key: 'stripAnsi', label: 'ANSI strip' },
    { key: 'trimTrailingWhitespace', label: 'trailing whitespace trim' },
    { key: 'collapseBlankLines', label: 'blank line collapse' },
  ] as const;
  const ALL_OFF = { minifyJson: false, collapseRepeatedLogs: false, dedupeBlocks: false, stripAnsi: false, trimTrailingWhitespace: false, collapseBlankLines: false };

  const attributionPairs: { id: string; text: string }[] = [];
  for (const { entry } of optimized) {
    attributionPairs.push({ id: `${entry.id}:prose`, text: optimizeLocally(entry.prompt, 'concise', ALL_OFF).optimizedPrompt });
    for (const rule of COMPRESSION_RULES) {
      const text = optimizeLocally(entry.prompt, 'concise', { ...ALL_OFF, [rule.key]: true }).optimizedPrompt;
      attributionPairs.push({ id: `${entry.id}:${rule.key}`, text });
    }
  }
  const attributionCounts = tokenize(attributionPairs);

  for (const row of rows) {
    row.proseOnly = attributionCounts.get(`${row.id}:prose`)!;
    // A dedup marker can cost a token or two, so clamp per-rule savings at zero.
    row.rulesSaved = COMPRESSION_RULES.map((rule) => ({
      label: rule.label,
      saved: Math.max(0, row.proseOnly - attributionCounts.get(`${row.id}:${rule.key}`)!),
    }));
  }

  const pad = (value: string | number, width: number, left = false) =>
    left ? String(value).padEnd(width) : String(value).padStart(width);

  console.log('Per prompt (real tiktoken o200k_base counts)');
  console.log(
    [pad('id', 5), pad('category', 24, true), pad('before', 7), pad('after', 6), pad('saved', 7), pad('%', 6), pad('details', 8, true)].join(' '),
  );
  for (const row of rows) {
    console.log(
      [
        pad(row.id, 5),
        pad(row.category, 24, true),
        pad(row.before, 7),
        pad(row.after, 6),
        pad(row.savedTokens, 7),
        pad(`${row.savedPercent}%`, 6),
        pad(row.intact ? 'kept' : 'LOST', 8, true),
      ].join(' '),
    );
    if (!row.intact) console.log(`      -> ${row.reason}`);
  }

  console.log('\nPer category (absolute tokens and percent)');
  console.log(
    [pad('category', 24, true), pad('n', 3), pad('before', 8), pad('after', 8), pad('saved', 7), pad('%', 7), pad('lost', 5)].join(' '),
  );
  const categories = [...new Set(rows.map((row) => row.category))].sort(
    (a, b) => CATEGORY_ORDER.indexOf(a) - CATEGORY_ORDER.indexOf(b),
  );
  for (const category of categories) {
    const group = rows.filter((row) => row.category === category);
    const before = group.reduce((total, row) => total + row.before, 0);
    const after = group.reduce((total, row) => total + row.after, 0);
    const lost = group.filter((row) => !row.intact).length;
    console.log(
      [
        pad(category, 24, true),
        pad(group.length, 3),
        pad(before, 8),
        pad(after, 8),
        pad(before - after, 7),
        pad(`${percentSaved(before, after)}%`, 7),
        pad(lost, 5),
      ].join(' '),
    );
  }

  const totalBefore = rows.reduce((total, row) => total + row.before, 0);
  const totalAfter = rows.reduce((total, row) => total + row.after, 0);
  console.log(
    `\nAll ${rows.length} prompts: ${totalBefore} -> ${totalAfter} tokens, ` +
      `${totalBefore - totalAfter} saved (${percentSaved(totalBefore, totalAfter)}%).`,
  );

  // Which rule saves the most, by attributable tokens.
  const ruleTokens = new Map<string, number>();
  for (const row of rows) {
    for (const rule of row.rulesSaved) {
      ruleTokens.set(rule.label, (ruleTokens.get(rule.label) ?? 0) + rule.saved);
    }
  }
  console.log('\nSavings by rule (tokens, each rule tested alone)');
  for (const [label, tokens] of [...ruleTokens.entries()].sort((a, b) => b[1] - a[1])) {
    console.log(`  ${pad(tokens, 6)} x ${label}`);
  }
  const proseSaved = rows.reduce((total, row) => total + (row.before - row.proseOnly), 0);
  console.log(`  ${pad(proseSaved, 6)} x prose rewrites (filler/greeting)`);

  const failures = rows.filter((row) => !row.intact);
  if (failures.length > 0) {
    console.error(`\nFAIL: ${failures.length} prompt(s) changed a protected detail:`);
    for (const row of failures) console.error(`  ${row.id} (${row.category}): ${row.reason}`);
    process.exitCode = 1;
    return;
  }

  console.log('\nOK: every protected detail was preserved.');
}

const FILE_FLAG = process.argv.indexOf('--file');
  const EXPLAIN_FLAG = process.argv.indexOf('--explain');

if (FILE_FLAG !== -1) {
  // Argument handling is strict: a missing path is a usage error, not an empty run.
  const path = process.argv[FILE_FLAG + 1];
  if (!path) {
    console.error('Usage: node benchmark/run.ts --file <path>');
    process.exitCode = 2;
  } else {
    process.exitCode = runSingleFile(path, EXPLAIN_FLAG !== -1);
  }
} else {
  main();
}
