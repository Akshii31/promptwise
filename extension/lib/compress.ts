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
function balancedSlice(text: string, start: number): string | null {
  const opener = text[start];
  if (opener !== '{' && opener !== '[') return null;

  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let index = start; index < text.length; index += 1) {
    const char = text[index]!;

    if (inString) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') inString = false;
      continue;
    }

    if (char === '"') inString = true;
    else if (char === '{' || char === '[') depth += 1;
    else if (char === '}' || char === ']') {
      depth -= 1;
      if (depth === 0) return text.slice(start, index + 1);
    }
  }

  return null;
}

function parsesAsJson(candidate: string): boolean {
  try {
    JSON.parse(candidate);
    return true;
  } catch {
    return false;
  }
}

/** Same shape, so nothing but whitespace changed. */
/**
 * The JSON guard: parse both versions and compare the values.
 *
 * Deliberately not a text search for the original block. The minified text is what gets
 * shown, so the only safe check is "does this still mean the same thing?" — parse both,
 * compare deeply. `JSON.stringify` is used purely as a canonical form for comparison; it
 * never produces output. Numbers like `1.50` and `1e5`, nested arrays and unicode all
 * normalise the same on both sides, so only a genuine value change can fail.
 */
function sameJson(before: string, after: string): boolean {
  if (before === after) return true;
  let left: unknown;
  let right: unknown;
  try {
    left = JSON.parse(before);
    right = JSON.parse(after);
  } catch {
    return false;
  }
  return deepEqual(left, right);
}

function deepEqual(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (typeof left === 'number' && typeof right === 'number') {
    return Number.isNaN(left) && Number.isNaN(right);
  }
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) {
      return false;
    }
    return left.every((value, index) => deepEqual(value, right[index]));
  }
  if (left && right && typeof left === 'object' && typeof right === 'object') {
    const a = left as Record<string, unknown>;
    const b = right as Record<string, unknown>;
    const keys = Object.keys(a);
    if (keys.length !== Object.keys(b).length) return false;
    return keys.every((key) => key in b && deepEqual(a[key], b[key]));
  }
  return false;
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
    if (worthwhile && parsesAsJson(candidate) && sameJson(candidate, minified)) {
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
    let end = index;
    let lastStamp = prefix.trim();
    while (end + 1 < lines.length) {
      const next = TIMESTAMP_PREFIX.exec(lines[end + 1]!);
      if (!next || lines[end + 1]!.slice(next[1]!.length) !== body) break;
      end += 1;
      lastStamp = next[1]!.trim();
    }

    const repeats = end - index + 1;
    if (repeats < MIN_REPEATS) {
      index += 1;
      continue;
    }

    // Replace the run with its first line plus a marker naming the count and last stamp.
    const start = starts[index]!;
    const stop = starts[end]! + lines[end]!.length;
    edits.push({
      start,
      end: stop,
      replacement: `${line} (repeated ${repeats} times, last at ${lastStamp})`,
    });
    collapsed += repeats - 1;
    index = end + 1;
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

  const edits: Edit[] = [];

  if (options.minifyJson !== false) {
    const { edits: jsonEdits, changed } = compressJson(segment);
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
    const { edits: logEdits, collapsed } = collapseLogs(segment);
    if (collapsed > 0) {
      edits.push(...logEdits);
      notes.push(
        collapsed === 1
          ? 'Collapsed 1 repeated log line, keeping the first and last timestamps.'
          : `Collapsed ${collapsed} repeated log lines, keeping the first and last timestamps.`,
      );
    }
  }

  if (options.dedupeBlocks !== false) {
    const { edits: blockEdits, removed } = dedupeBlocks(segment);
    if (removed > 0) {
      edits.push(...blockEdits);
      notes.push(
        removed === 1
          ? 'Removed 1 exactly duplicated block, leaving a marker where it was.'
          : `Removed ${removed} exactly duplicated blocks, leaving a marker where each was.`,
      );
    }
  }

  if (edits.length === 0) return { text: segment, payloads: [], notes };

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

  let text = segment;
  for (const { edit, index } of accepted) {
    payloads.push(edit.replacement);
    text =
      text.slice(0, edit.start) +
      `${PAYLOAD_OPEN}${index}${PAYLOAD_CLOSE}` +
      text.slice(edit.end);
  }

  return { text, payloads, notes };
}
