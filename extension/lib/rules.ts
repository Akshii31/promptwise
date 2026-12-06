/**
 * Deterministic prompt rewriting — no model, no network, no cost.
 *
 * This runs entirely in the browser and is the fallback for devices that cannot run
 * local inference. It is a rule engine, not a language model: every change it makes is
 * one of a small set of documented transformations, so it can explain itself exactly.
 *
 * The safety model, in order:
 *
 *  1. **Protect** code fences, inline code, URLs, quoted strings and `{{placeholders}}`
 *     by swapping them for opaque tokens. A transformation physically cannot edit them,
 *     because it never sees them.
 *  2. **Transform** only the unprotected text.
 *  3. **Restore** the protected spans.
 *  4. **Verify** that every protected span, every number, and every hard constraint
 *     keyword from the input still exists in the output.
 *  5. **Fall back** to the original text, with a warning, if verification fails.
 *
 * Step 5 is the important one: a shorter prompt that lost a requirement is a failure,
 * so the engine would rather return the input unchanged than return a plausible lie.
 */

import type { OptimizationMode } from '@/types/optimization';
import {
  type CompressionOptions,
  compressSegment,
  restorePayloads,
} from './compress.ts';
import { jsonBlockSurvives, jsonValuesIn } from './json-value.ts';

const FENCE_OPEN = '\uE004';
const FENCE_CLOSE = '\uE005';

function restoreFences(text: string, fenced: string[]): string {
  return text.replace(
    new RegExp(`${FENCE_OPEN}(\\d+)${FENCE_CLOSE}`, 'g'),
    (whole, index: string) => fenced[Number(index)] ?? whole,
  );
}

export type RuleOptimization = {
  optimizedPrompt: string;
  changeSummary: string[];
  preservedRequirements: string[];
  /** Non-fatal notes, e.g. why a mode was downgraded or verification reverted. */
  warnings: string[];
};

// ---------------------------------------------------------------------------
// Protection
// ---------------------------------------------------------------------------

/**
 * Private-use characters as delimiters. They cannot appear in a normal prompt and are
 * not matched by `\b`, so a placeholder can never be mistaken for prose or a number.
 */
const OPEN = '\uE000';
const CLOSE = '\uE001';

const PROTECTED_PATTERNS: readonly RegExp[] = [
  /```[\s\S]*?```/g, // fenced code blocks
  /`[^`\n]+`/g, // inline code
  /https?:\/\/[^\s<>"')\]]+/g, // URLs
  /\b[\w.+-]+@[\w-]+\.[\w.-]+\b/g, // email addresses
  /\{\{[\s\S]*?\}\}/g, // {{placeholders}}
  /"([^"\\\n]|\\.)*"/g, // double-quoted strings
];

type Shielded = {
  text: string;
  spans: string[];
};

type Span = { start: number; end: number; text: string };

/**
 * Replace protected spans with opaque tokens.
 *
 * Every pattern is matched against the **original** input, then overlapping matches are
 * dropped (earliest start wins, longest first at the same start). Substituting pattern by
 * pattern instead would mean a later pattern sees earlier sentinels: a quoted URL became
 * the span `""\uE0000\uE001""`, which can never appear in any output and made the
 * verbatim check fail even when the text was returned unchanged.
 */
function protect(input: string): Shielded {
  const found: Span[] = [];

  for (const pattern of PROTECTED_PATTERNS) {
    const scanner = new RegExp(pattern.source, pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`);
    let match: RegExpExecArray | null;
    while ((match = scanner.exec(input)) !== null) {
      if (match[0].length === 0) {
        scanner.lastIndex += 1;
        continue;
      }
      found.push({ start: match.index, end: match.index + match[0].length, text: match[0] });
    }
  }

  // Earliest first, and the longest match at the same start, so a fenced block wins over
  // the inline-code or quoted-string pattern that overlaps it.
  found.sort((a, b) => a.start - b.start || b.end - a.end);

  const spans: string[] = [];
  const accepted: Span[] = [];
  let floor = -1;
  for (const span of found) {
    if (span.start < floor) continue;
    accepted.push(span);
    spans.push(span.text);
    floor = span.end;
  }

  let text = '';
  let cursor = 0;
  for (let index = 0; index < accepted.length; index += 1) {
    const span = accepted[index]!;
    text += input.slice(cursor, span.start) + `${OPEN}${index}${CLOSE}`;
    cursor = span.end;
  }
  text += input.slice(cursor);

  return { text, spans };
}

function restore(text: string, spans: string[]): string {
  return text.replace(
    new RegExp(`${OPEN}(\\d+)${CLOSE}`, 'g'),
    (whole, index: string) => spans[Number(index)] ?? whole,
  );
}

// ---------------------------------------------------------------------------
// Verification
// ---------------------------------------------------------------------------

const NUMBER_PATTERN = /\d+(?:[.,]\d+)*%?/g;

/** Words that carry a hard requirement. Losing one changes what the user asked for. */
const CONSTRAINT_WORDS: readonly string[] = [
  'must',
  'never',
  'only',
  'exactly',
  'unless',
  'always',
  'required',
  'do not',
  "don't",
  'cannot',
  "can't",
  'at least',
  'at most',
  'no more than',
];

function countOccurrences(haystack: string, needle: string): number {
  if (!needle) return 0;
  return haystack.split(needle).length - 1;
}

function numberMultiset(text: string): Map<string, number> {
  const counts = new Map<string, number>();
  for (const match of text.match(NUMBER_PATTERN) ?? []) {
    counts.set(match, (counts.get(match) ?? 0) + 1);
  }
  return counts;
}

/**
 * Every fact the output must still contain, compared against the input.
 *
 * Returns the list of things that were lost. An empty list means the rewrite is safe
 * to show.
 */
export function findLostContent(original: string, candidate: string): string[] {
  const lost: string[] = [];

  // Numbers: multiset comparison, so "5" cannot silently become "3", and dropping one
  // of two "5"s is also caught.
  const before = numberMultiset(original);
  const after = numberMultiset(candidate);
  for (const [value, count] of before) {
    if ((after.get(value) ?? 0) < count) lost.push(`number ${value}`);
  }

  // Hard constraint words, case-insensitive on a word boundary.
  const originalLower = original.toLowerCase();
  const candidateLower = candidate.toLowerCase();
  for (const word of CONSTRAINT_WORDS) {
    const had = countOccurrences(originalLower, word);
    if (had === 0) continue;
    const has = countOccurrences(candidateLower, word);
    if (has < had) lost.push(`constraint "${word}"`);
  }

  // Every JSON value on each side, computed once, so a span that parses as JSON can be
  // decided by meaning instead of raw text.
  const candidateJsonValues = jsonValuesIn(candidate).map((entry) => entry.value);

  // URLs and code must survive verbatim. A span that is itself JSON is exempt when the
  // candidate still holds an equal value: minifying removes whitespace only, so quoted
  // strings and numeric-looking strings inside it legitimately stop matching as text.
  const { spans } = protect(original);
  for (const span of spans) {
    if (candidate.includes(span)) continue;
    if (jsonBlockSurvives(span, candidateJsonValues)) continue;
    lost.push(`verbatim "${truncate(span, 40)}"`);
  }

  return lost;
}

/** How many dropped details the warning names before it starts counting the rest. */
const MAX_LISTED_DETAILS = 5;

/** "a, b, c, d, e and 3 more" — a long list must not swamp the panel. */
export function summariseDetails(details: readonly string[]): string {
  if (details.length <= MAX_LISTED_DETAILS) return details.join(', ');
  const listed = details.slice(0, MAX_LISTED_DETAILS).join(', ');
  const remaining = details.length - MAX_LISTED_DETAILS;
  return `${listed} and ${remaining} more`;
}

function truncate(value: string, max: number): string {
  const flat = value.replace(/\s+/g, ' ').trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1)}…`;
}

// ---------------------------------------------------------------------------
// Transformations (operate on protected text only)
// ---------------------------------------------------------------------------

type Replacement = {
  pattern: RegExp;
  replacement: string;
  /** Shown in "What changed" the first time the rule fires. */
  label: string;
};

/**
 * Filler that can be removed without changing what the user asked for.
 *
 * Deliberately conservative: intensity words ("very", "really", "extremely") are NOT
 * removed, because dropping them weakens emphasis the user may have intended.
 */
const FILLER_RULES: readonly Replacement[] = [
  // Removes "please"/"kindly" including the space before it, so "and simple please."
  // becomes "and simple." rather than leaving a double space.
  {
    pattern: /\s*\bplease\b(?=[\s.,!?;:]|$)/gi,
    replacement: '',
    label: 'Removed "please".',
  },
  {
    pattern: /\s*\bkindly\b(?=[\s.,!?;:]|$)/gi,
    replacement: '',
    label: 'Removed "kindly".',
  },
  { pattern: /\bbasically,?\s+/gi, replacement: '', label: 'Removed filler "basically".' },
  { pattern: /\bactually,?\s+/gi, replacement: '', label: 'Removed filler "actually".' },
  { pattern: /\bjust\s+/gi, replacement: '', label: 'Removed filler "just".' },
  { pattern: /\bsimply\s+/gi, replacement: '', label: 'Removed filler "simply".' },
  {
    pattern: /\bin order to\b/gi,
    replacement: 'to',
    label: 'Shortened "in order to" to "to".',
  },
  {
    pattern: /\bdue to the fact that\b/gi,
    replacement: 'because',
    label: 'Shortened "due to the fact that" to "because".',
  },
  {
    pattern: /\bat this point in time\b/gi,
    replacement: 'now',
    label: 'Shortened "at this point in time" to "now".',
  },
  {
    pattern: /\bin the event that\b/gi,
    replacement: 'if',
    label: 'Shortened "in the event that" to "if".',
  },
  {
    pattern: /\ba large number of\b/gi,
    replacement: 'many',
    label: 'Shortened "a large number of" to "many".',
  },
  {
    pattern: /\band also\b/gi,
    replacement: 'and',
    label: 'Removed redundant "also".',
  },
  {
    pattern: /\bwhat I would like you to do is\b/gi,
    replacement: '',
    label: 'Removed padding before the instruction.',
  },
];

/**
 * A greeting at the very start of a prompt is pure ceremony. Matched as a whole phrase
 * including its comma, because removing just "Hi " leaves a broken "there, can you…".
 */
const LEADING_GREETING = /^(?:hi|hello|hey)(?:\s+there)?\s*[,!.]?\s*/i;

function applyFillers(text: string, summary: string[]): string {
  let result = text;
  for (const rule of FILLER_RULES) {
    const before = result;
    result = result.replace(rule.pattern, rule.replacement);
    if (result !== before && !summary.includes(rule.label)) summary.push(rule.label);
  }
  return result;
}

/** Records that a mode degraded, so the UI can say so instead of hiding it. */
function noteFallback(summary: string[], label: string): void {
  if (!summary.includes(label)) summary.push(label);
}

function collapseWhitespace(text: string): string {
  return text
    .replace(/[ \t]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function capitaliseFirst(text: string): string {
  if (!text) return text;
  const first = text[0]!;
  // Leave protected tokens and deliberate lowercase (e.g. `npm`, URLs) alone.
  if (first === OPEN || /[a-z]/.test(first) === false) return text;
  return first.toUpperCase() + text.slice(1);
}

function ensureTerminalPunctuation(text: string): string {
  if (!text) return text;
  const last = text.trimEnd().slice(-1);
  if ('.!?:;`'.includes(last) || last === CLOSE) return text;
  return `${text.trimEnd()}.`;
}

export function splitSentences(text: string): string[] {
  // Split on sentence enders followed by whitespace and a fresh sentence. The
  // lookahead stops "e.g. foo" and "v1.2 beta" from being torn apart.
  return text
    .split(/(?<=[.!?])\s+(?=[A-Z0-9"'([])/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
}

function dedupeSentences(sentences: string[], summary: string[]): string[] {
  const seen = new Set<string>();
  const kept: string[] = [];

  for (const sentence of sentences) {
    const key = sentence.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    if (!key) continue;
    if (seen.has(key)) {
      const label = 'Removed a duplicated instruction.';
      if (!summary.includes(label)) summary.push(label);
      continue;
    }
    seen.add(key);
    kept.push(sentence);
  }

  return kept;
}

// ---------------------------------------------------------------------------
// Modes
// ---------------------------------------------------------------------------

function rewriteConcise(shielded: string, summary: string[]): string {
  const sentences = splitSentences(shielded);
  const unique = dedupeSentences(sentences, summary);

  const rewritten = unique.map((sentence, index) => {
    let text = sentence.trim();

    // Only the opening sentence can carry a greeting, and only as a whole phrase.
    if (index === 0) {
      const withoutGreeting = text.replace(LEADING_GREETING, '');
      if (withoutGreeting !== text) {
        text = withoutGreeting;
        if (!summary.includes('Removed the greeting.')) summary.push('Removed the greeting.');
      }
    }

    return capitaliseFirst(applyFillers(text, summary).trim());
  });

  const joined = rewritten.filter((sentence) => sentence.length > 0).join(' ');
  return ensureTerminalPunctuation(collapseWhitespace(joined));
}

function rewriteClarify(shielded: string, summary: string[]): string {
  // Clarify is intentionally lighter than concise: it fixes structure without
  // shortening, because the user asked for clarity rather than brevity.
  let text = shielded.replace(/\band also\b/gi, ', and');

  const runOnSplit = text.replace(
    /,\s*and\s+(?=[a-z])/g,
    '. Also, ',
  );
  if (runOnSplit !== text) {
    const label = 'Split a run-on sentence into separate instructions.';
    if (!summary.includes(label)) summary.push(label);
    text = runOnSplit;
  }

  const sentences = splitSentences(text).map((sentence) => {
    const trimmed = sentence.trim();
    return capitaliseFirst(ensureTerminalPunctuation(trimmed));
  });

  return collapseWhitespace(sentences.join(' '));
}

const CONSTRAINT_HINTS = /\b(must|never|only|exactly|unless|always|required|do not|don't|cannot|at least|at most|no more than|limit|maximum|minimum)\b/i;
const FORMAT_HINTS = /\b(return|output|respond|format|json|markdown|bullet|table|list|sentence|paragraph|word|character|line)\b/i;

function rewriteStructured(shielded: string, summary: string[]): string {
  const sentences = dedupeSentences(splitSentences(shielded), summary);
  if (sentences.length < 3) {
    // Too short to section usefully; forcing headings would only add noise.
    noteFallback(summary, 'Nothing to section: the prompt is too short, so it was only clarified.');
    return rewriteClarify(shielded, summary);
  }

  const constraints: string[] = [];
  const formats: string[] = [];
  const task: string[] = [];

  for (const sentence of sentences) {
    if (CONSTRAINT_HINTS.test(sentence)) constraints.push(sentence);
    else if (FORMAT_HINTS.test(sentence)) formats.push(sentence);
    else task.push(sentence);
  }

  // If everything landed in one bucket there is nothing to section.
  if (task.length === 0 || (constraints.length === 0 && formats.length === 0)) {
    noteFallback(
      summary,
      'Nothing to section: the prompt has no separable constraints, so it was only clarified.',
    );
    return rewriteClarify(shielded, summary);
  }

  const blocks: string[] = [];
  blocks.push(['Task', task.join(' ')].join('\n'));
  if (constraints.length > 0) {
    blocks.push(['Constraints', ...constraints.map((c) => `- ${c}`)].join('\n'));
  }
  if (formats.length > 0) {
    blocks.push(['Output format', ...formats.map((f) => `- ${f}`)].join('\n'));
  }

  const label = 'Grouped instructions into labelled sections.';
  if (!summary.includes(label)) summary.push(label);

  return collapseWhitespace(blocks.join('\n\n'));
}

// ---------------------------------------------------------------------------
// Public entry point
// ---------------------------------------------------------------------------

/**
 * Rewrite a prompt locally, deterministically, and without a network call.
 *
 * The result is verified before it is returned. If any number, constraint word, URL or
 * code span would be lost, the original prompt comes back unchanged with a warning —
 * never a shortened prompt that quietly dropped a requirement.
 */
export function optimizeLocally(
  prompt: string,
  mode: OptimizationMode,
  options: CompressionOptions = {},
): RuleOptimization {
  const original = prompt.trim();
  const summary: string[] = [];
  const warnings: string[] = [];

  if (original.length === 0) {
    return {
      optimizedPrompt: '',
      changeSummary: [],
      preservedRequirements: [],
      warnings: ['The prompt is empty; nothing to rewrite.'],
    };
  }

  // Fenced code is split out first and re-inserted untouched at the end. Compression
  // only ever sees prose, so a code block cannot be minified or deduplicated even if
  // it happens to look like JSON.
  const fenced: string[] = [];
  const withoutFences = original.replace(/```[\s\S]*?```/g, (match) => {
    fenced.push(match);
    return `\uE004${fenced.length - 1}\uE005`;
  });

  const compression = compressSegment(withoutFences, options, 0);
  const compressedPayloads = compression.payloads;

  // Restore fenced code before the engine's own protector runs, so it is shielded by
  // the same span mechanism as inline code.
  const compressible = restoreFences(compression.text, fenced);
  const { text: shielded, spans } = protect(compressible);

  let rewritten: string;
  if (mode === 'concise') {
    rewritten = rewriteConcise(shielded, summary);
  } else if (mode === 'structured') {
    rewritten = rewriteStructured(shielded, summary);
  } else {
    rewritten = rewriteClarify(shielded, summary);
  }

  // Payload sentinels survive the prose rewrite untouched, then come back verbatim.
  const withPayloads = restorePayloads(restore(rewritten, spans), compressedPayloads);
  const candidate = restoreFences(withPayloads, fenced).trim();

  // The rewrite is checked against the *compressed* baseline, not the raw original.
  // Deduplication deliberately removes one copy of a repeated block, so comparing with
  // the original would look like data loss and revert an otherwise safe rewrite. The
  // compression step is lossless by construction: JSON keeps every token except
  // whitespace, log runs keep every distinct line body plus the first and last stamps,
  // and a deduped block is byte-identical to the copy that was kept.
  const baseline = restorePayloads(
    restoreFences(compression.text, fenced),
    compressedPayloads,
  ).trim();

  for (const note of compression.notes) {
    if (!summary.includes(note)) summary.push(note);
  }

  // An empty candidate would be worse than the original.
  if (candidate.length === 0) {
    return {
      optimizedPrompt: original,
      changeSummary: [],
      preservedRequirements: describePreserved(original),
      warnings: ['The rewrite produced nothing usable, so the original was kept.'],
    };
  }

  const lost = findLostContent(baseline, candidate);
  if (lost.length > 0) {
    return {
      optimizedPrompt: original,
      changeSummary: [],
      preservedRequirements: describePreserved(original),
      warnings: [
        `Kept the original: the rewrite would have dropped ${summariseDetails(lost)}.`,
      ],
    };
  }

  // Never-worse rule: a rewrite that does not strictly reduce the token count is not a
  // saving. Return the original byte for byte rather than a same-size or longer prompt.
  const beforeTokens = estimateTokens(original);
  const afterTokens = estimateTokens(candidate);
  if (afterTokens >= beforeTokens) {
    return {
      optimizedPrompt: original,
      changeSummary: [],
      preservedRequirements: describePreserved(original),
      warnings: [
        `No safe savings: the rewrite was ${afterTokens} tokens against ${beforeTokens} ` +
          'for the original, so the original was kept unchanged.',
      ],
    };
  }

  if (summary.length === 0) {
    summary.push('No safe automatic changes applied; the prompt was already tight.');
  }

  return {
    optimizedPrompt: candidate,
    changeSummary: summary,
    preservedRequirements: describePreserved(original),
    warnings,
  };
}

/** Human-readable list of what verification confirmed, for the results panel. */
export function describePreserved(original: string): string[] {
  const preserved: string[] = [];

  const numbers = [...new Set(original.match(NUMBER_PATTERN) ?? [])];
  if (numbers.length > 0) {
    preserved.push(
      `${numbers.length} number${numbers.length === 1 ? '' : 's'} unchanged: ${numbers
        .slice(0, 5)
        .join(', ')}${numbers.length > 5 ? '…' : ''}`,
    );
  }

  const { spans } = protect(original);
  const urls = spans.filter((span) => /^https?:\/\//i.test(span));
  if (urls.length > 0) {
    preserved.push(`${urls.length} link${urls.length === 1 ? '' : 's'} kept verbatim`);
  }

  const code = spans.filter((span) => span.startsWith('```') || span.startsWith('`'));
  if (code.length > 0) {
    preserved.push(`${code.length} code span${code.length === 1 ? '' : 's'} untouched`);
  }

  const constraints = CONSTRAINT_WORDS.filter((word) =>
    new RegExp(`\\b${escapeRegExp(word)}\\b`, 'i').test(original),
  );
  if (constraints.length > 0) {
    preserved.push(`Requirement words kept: ${constraints.join(', ')}`);
  }

  if (preserved.length === 0) {
    preserved.push('No numbers, links, code, or requirement words to protect.');
  }

  return preserved;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * A token *estimate* for the local path.
 *
 * Documented approximation: roughly four characters per token for English prose. It is
 * an estimate and must be labelled `estimated` by every caller — never presented as a
 * provider-reported count. The backend uses `tiktoken` and is more accurate.
 */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  return Math.max(1, Math.ceil(text.length / 4));
}
