/**
 * Lossless compression of *pasted payloads*.
 *
 * The rule engine removes filler words. This module addresses the other half of a long
 * prompt: pasted JSON, repeated log lines, and duplicated blocks. Every rule here is
 * lossless — nothing a reader needs is discarded:
 *
 *  - JSON is minified by removing insignificant whitespace **only**. Keys, values,
 *    types and key order are untouched, because the text is not re-serialized; a
 *    token-aware scanner drops whitespace outside strings and leaves each token as it
 *    was written. If the text does not parse as JSON, it is left completely alone.
 *  - Consecutive log lines that differ only in their timestamp collapse to the first
 *    line plus a marker naming the repeat count and the last timestamp.
 *  - Blocks that appear twice word-for-word keep the first and say the rest repeated.
 *
 * Deliberately out of scope: stack-trace trimming, and anything else that would drop
 * information. Fenced code blocks are never touched at all — the caller splits them out
 * before calling in.
 *
 * Compressed payloads are returned as opaque spans, so the prose rewrites cannot edit
 * them. The caller restores them verbatim.
 */

import { balancedSlice, sameJsonValue } from './json-value.ts';

/** Distinct from the code/URL sentinels in `rules.ts`, so the two cannot collide. */
export const PAYLOAD_OPEN = '\uE002';
export const PAYLOAD_CLOSE = '\uE003';

export type CompressionOptions = {
  /** Minify pasted JSON that parses. Default true. */
  minifyJson?: boolean;
  /** Collapse consecutive log lines that differ only by timestamp. Default true. */
  collapseRepeatedLogs?: boolean;
  /** Keep one copy of an exactly duplicated block. Default true. */
  dedupeBlocks?: boolean;
  /** Strip ANSI escape codes from the prose. Default true. */
  stripAnsi?: boolean;
  /** Trim trailing whitespace from each line. Default true. */
  trimTrailingWhitespace?: boolean;
  /** Collapse runs of 3+ blank lines into 1. Default true. */
  /** Collapse runs of 3+ identical lines (blank lines between them are allowed), with no timestamp needed. Short lines such as '}' or '---' never qualify. Default true. */
  collapseRepeatedLines?: boolean;
  collapseBlankLines?: boolean;
};

export type CompressionResult = {
  /** Text with each compressed payload replaced by a sentinel. */
  text: string;
  /** Payloads in sentinel-index order. */
  payloads: string[];
  /** Human-readable notes for the change summary. */
  notes: string[];
};

/** A replacement of `[start, end)` in the working text with `replacement`. */
type Edit = { start: number; end: number; replacement: string };

export function restorePayloads(text: string, payloads: string[]): string {
  return text.replace(
    new RegExp(`${PAYLOAD_OPEN}(\\d+)${PAYLOAD_CLOSE}`, 'g'),
    (whole, index: string) => payloads[Number(index)] ?? whole,
  );
}

// ---------------------------------------------------------------------------
// JSON
// ---------------------------------------------------------------------------

/**
 * Remove whitespace that is not inside a string.
 *
 * Written as a scanner rather than `JSON.parse` + `JSON.stringify` on purpose: a
 * round trip would reformat numbers (`1.50` -> `1.5`) and could reorder nothing but
 * still rewrite escapes. Removing whitespace cannot change any value.
 */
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

/** Find the balanced `{...}` or `[...]` starting at `start`, or null. */
function parsesAsJson(candidate: string): boolean {
  try {
    JSON.parse(candidate);
    return true;
  } catch {
    return false;
  }
}

function compressJson(segment: string): { text: string; changed: number; edits: Edit[] } {
  const edits: Edit[] = [];
  let index = 0;

  while (index < segment.length) {
    const char = segment[index];
    if (char !== '{' && char !== '[') {
      index += 1;
      continue;
    }

    const candidate = balancedSlice(segment, index);
    if (candidate === null) {
      index += 1;
      continue;
    }

    // Only worth touching if it parses and actually has whitespace to remove.
    const minified = stripJsonWhitespace(candidate);
    const worthwhile = minified.length < candidate.length;
    if (worthwhile && parsesAsJson(candidate) && sameJsonValue(candidate, minified)) {
      edits.push({ start: index, end: index + candidate.length, replacement: minified });
      index += candidate.length;
      continue;
    }

    index += candidate.length;
  }

  return { text: segment, changed: edits.length, edits };
}

// ---------------------------------------------------------------------------
// Repeated log lines
// ---------------------------------------------------------------------------

/**
 * A leading timestamp, e.g. `2024-01-01T10:00:00Z`, `[2024-01-01 10:00:00]`, or the
 * space-separated `2024-01-01 10:00:00,123` form some loggers emit.
 *
 * "Identical" for this rule means: after removing *only* this prefix, two lines are
 * byte-for-byte equal. Anything else — extra text, different level, different message,
 * different whitespace inside the body — keeps the run from collapsing.
 */
const TIMESTAMP_PREFIX =
  /^(\s*\[?\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:[.,]\d+)?(?:Z|[+-]\d{2}:?\d{2})?\]?\s*)/;

const MIN_REPEATS = 3;

function collapseLogs(segment: string): {
  text: string;
  collapsed: number;
  edits: Edit[];
} {
  const lines = segment.split('\n');
  const edits: Edit[] = [];
  let collapsed = 0;
  let index = 0;
  // Byte offset of the start of each line, so an edit can name its span precisely.
  const starts: number[] = [];
  let offset = 0;
  for (const line of lines) {
    starts.push(offset);
    offset += line.length + 1;
  }

  while (index < lines.length) {
    const line = lines[index]!;
    const match = TIMESTAMP_PREFIX.exec(line);
    if (!match) {
      index += 1;
      continue;
    }

    const prefix = match[1]!;
    const body = line.slice(prefix.length);
    if (!body.trim()) {
      index += 1;
      continue;
    }

    // Consecutive lines with exactly the same body but their own timestamp.
    // Lines separated only by blank lines also count as part of the same run.
    // repeatCount only counts lines that match the body (not blank lines).
    let repeatCount = 1;
    let lastMatchedIndex = index;
    let lastStamp = prefix.trim();
    while (true) {
      let nextIndex = lastMatchedIndex + 1;
      // Skip blank lines between matching lines.
      while (nextIndex < lines.length && lines[nextIndex]!.trim() === '') {
        nextIndex += 1;
      }
      if (nextIndex >= lines.length) break;
      const next = TIMESTAMP_PREFIX.exec(lines[nextIndex]!);
      if (!next || lines[nextIndex]!.slice(next[1]!.length) !== body) break;
      repeatCount += 1;
      lastMatchedIndex = nextIndex;
      lastStamp = next[1]!.trim();
    }

    const repeats = repeatCount;
    if (repeats < MIN_REPEATS) {
      index += 1;
      continue;
    }

    // Replace the run with its first line plus a marker naming the count and last stamp.
    const start = starts[index]!;
    const stop = starts[lastMatchedIndex]! + lines[lastMatchedIndex]!.length;
    edits.push({
      start,
      end: stop,
      replacement: `${line} (repeated ${repeats} times, last at ${lastStamp})`,
    });
    collapsed += repeats - 1;
    index = lastMatchedIndex + 1;
  }

  return { text: segment, collapsed, edits };
}

// ---------------------------------------------------------------------------
// Duplicated blocks
// ---------------------------------------------------------------------------

const MIN_BLOCK_CHARS = 80;

function dedupeBlocks(segment: string): { text: string; removed: number; edits: Edit[] } {
  const blocks = segment.split(/\n\s*\n/);
  if (blocks.length < 2) return { text: segment, removed: 0, edits: [] };

  const seen = new Set<string>();
  const edits: Edit[] = [];
  let removed = 0;

  // Track where each block starts in the original text, so a later copy can be replaced
  // in place without disturbing the first copy's exact bytes.
  let offset = 0;
  for (let index = 0; index < blocks.length; index += 1) {
    const block = blocks[index]!;
    const key = block.trim();
    if (key && key.length >= MIN_BLOCK_CHARS && seen.has(key)) {
      // A marker, not a deletion: the reader can see that content was here.
      edits.push({
        start: offset,
        end: offset + block.length,
        replacement: '(this block was repeated verbatim above and was removed here)',
      });
      removed += 1;
    } else if (key) {
      seen.add(key);
    }
    offset += block.length + 2; // the separator that split() removed
  }

  return { text: segment, removed, edits };
}

// ---------------------------------------------------------------------------

/*** Collapse runs of 3+ identical lines (blank lines between them are allowed), with no timestamp needed. Short lines such as "}" or "---" never qualify. */
const MIN_LINE_CHARS = 10;
const MIN_LINE_REPEATS = 3;

/** Collapse runs of 3+ identical lines (blank lines between them are allowed), with no timestamp needed. Short lines such as "}" or "---" never qualify. */
function collapseRepeatedLines(segment: string): { collapsed: number; edits: Edit[] } {
  const edits: Edit[] = [];
  let collapsed = 0;

  const lines = segment.split('\n');
  const starts: number[] = [];
  let offset = 0;
  for (const line of lines) {
    starts.push(offset);
    offset += line.length + 1;
  }

  let index = 0;
  while (index < lines.length) {
    const line = lines[index]!;
    if (line.replace(/\s/g, "").length < MIN_LINE_CHARS) {
      index += 1;
      continue;
    }

    let repeats = 1;
    let last = index;
    let probe = index + 1;
    while (probe < lines.length) {
      if (lines[probe]!.trim() === "") {
        probe += 1;
        continue;
      }
      if (lines[probe] !== line) break;
      repeats += 1;
      last = probe;
      probe += 1;
    }

    if (repeats < MIN_LINE_REPEATS) {
      index += 1;
      continue;
    }

    const eol = line.endsWith('\r') ? '\r' : "";
    const visible = eol ? line.slice(0, -1) : line;
    edits.push({
      start: starts[index]!,
      end: starts[last]! + lines[last]!.length,
      replacement: `${visible} (repeated ${repeats} times)${eol}`,
    });
    collapsed += repeats - 1;
    index = last + 1;
  }

  return { collapsed, edits };
}

/** Strip ANSI escape codes left behind by some loggers or terminal tools. */
function stripAnsi(text: string): string {
  // CSI sequences (color, cursor, erase) and OSC sequences (title, etc.)
  return text.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '').replace(/\x1b\][^\x07]*\x07/g, '');
}

/** Remove trailing whitespace from every line in the text. */
function trimTrailingWhitespace(text: string): string {
  // Remove trailing whitespace from each line.
  const lines = text.split('\n');
  const trimmed = lines.map((line) => line.replace(/[ \t]+$/, '')).join('\n');
  // If the original text had a trailing newline, re-add it if it was a segment ending newline.
  // We do NOT strip the segment's final newline; the caller expects segments to end with their newline.
  const hasTrailingNewline = text.endsWith('\n');
  return trimmed;
}

/** Collapse runs of 3+ consecutive blank lines into a single blank line. */
function collapseBlankLines(text: string): string {
  const lines = text.split('\n');
  const result: string[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    // Check if current line is blank (empty or whitespace only, including tabs)
    const isBlank = line! === '' || /^[ \t]*$/.test(line!);
    // TypeScript narrowing: line is string because i < lines.length
    if (isBlank) {
      // Count consecutive blank lines starting at i
      let blankCount = 0;
      let j = i;
      while (j < lines.length && /^[ \t]*$/.test((lines[j] ?? '').toString())) {
        blankCount += 1;
        j += 1;
      }
      if (blankCount >= 3) {
        // Collapse: keep exactly one blank line
        result.push('');
        i = j; // skip all the blank lines
      } else {
        // 1-2 blank lines: keep them all
        while (blankCount > 0) {
          result.push('');
          blankCount -= 1;
        }
        i = j; // skip all the blank lines
      }
    } else {
      // Non-blank line: preserve as-is, including indentation
      result.push(line!);
      i += 1;
    }
  }
  return result.join('\n');
}

/**
 * Compress the payloads in one prose segment (a stretch with no fenced code).
 *
 * Each detected payload becomes an opaque span so the prose rewrites leave it alone.
 */
export function compressSegment(
  segment: string,
  options: CompressionOptions,
  startIndex: number,
): CompressionResult {
  const notes: string[] = [];
  let nextIndex = startIndex;

  // Apply the simple, whole-text transformations first, so the edit-based rules
  // (JSON, logs, blocks) operate on the cleaned text.
  let working = segment;

  if (options.stripAnsi !== false) {
    const cleaned = stripAnsi(working);
    if (cleaned !== working) {
      working = cleaned;
      notes.push('Stripped ANSI escape codes.');
    }
  }

  if (options.trimTrailingWhitespace === true) {
    const cleaned = trimTrailingWhitespace(working);
    if (cleaned !== working) {
      working = cleaned;
      notes.push('Trimmed trailing whitespace.');
    }
  }

  if (options.collapseBlankLines === true) {
    const cleaned = collapseBlankLines(working);
    if (cleaned !== working) {
      working = cleaned;
      notes.push('Collapsed runs of 3+ blank lines to 1.');
    }
  }

  const edits: Edit[] = [];

  // All edit-based rules work against `working`, which already had the
  // simple transformations applied above.

  if (options.minifyJson !== false) {
    const { edits: jsonEdits, changed } = compressJson(working);
    if (changed > 0) {
      edits.push(...jsonEdits);
      notes.push(
        changed === 1
          ? 'Minified pasted JSON by removing whitespace; keys, values and order are unchanged.'
          : `Minified ${changed} pasted JSON payloads by removing whitespace; keys, values and order are unchanged.`,
      );
    }
  }

  if (options.collapseRepeatedLogs !== false) {
    const { edits: logEdits, collapsed } = collapseLogs(working);
    if (collapsed > 0) {
      edits.push(...logEdits);
      notes.push(
        collapsed === 1
          ? 'Collapsed 1 repeated log line, keeping the first and last timestamps.'
          : `Collapsed ${collapsed} repeated log lines, keeping the first and last timestamps.`,
      );
    }
  }

  if (options.collapseRepeatedLines !== false) {
    const { edits: lineEdits, collapsed } = collapseRepeatedLines(working);
    if (collapsed > 0) {
      edits.push(...lineEdits);
      notes.push(`Collapsed ${collapsed} repeated identical line${collapsed === 1 ? '' : 's'}.`);
    }
  }

  if (options.dedupeBlocks !== false) {
    const { edits: blockEdits, removed } = dedupeBlocks(working);
    if (removed > 0) {
      edits.push(...blockEdits);
      notes.push(
        removed === 1
          ? 'Removed 1 exactly duplicated block, leaving a marker where it was.'
          : `Removed ${removed} exactly duplicated blocks, leaving a marker where each was.`,
      );
    }
  }

  if (edits.length === 0) return { text: working, payloads: [], notes };

  // Apply the edits right-to-left so earlier offsets stay valid, dropping any that
  // overlap an already applied one (the JSON and log rules can both claim a line).
  const ordered = [...edits].sort((a, b) => b.start - a.start);
  const payloads: string[] = [];
  let floor = Number.POSITIVE_INFINITY;
  const accepted: { edit: Edit; index: number }[] = [];
  for (const edit of ordered) {
    if (edit.end > floor) continue; // overlaps a later span; leave that text as it was
    floor = edit.start;
    accepted.push({ edit, index: nextIndex });
    nextIndex += 1;
  }

  let text = working;
  for (const { edit, index } of accepted) {
    payloads.push(edit.replacement);
    text =
      text.slice(0, edit.start) +
      `${PAYLOAD_OPEN}${index}${PAYLOAD_CLOSE}` +
      text.slice(edit.end);
  }

  return { text, payloads, notes };
}

