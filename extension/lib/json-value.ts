/**
 * JSON value comparison, shared by the compressor and the verification step.
 *
 * Lives in its own module so there is exactly one definition of "the same JSON". The
 * guard in `compress.ts` and `findLostContent` in `rules.ts` both call this, which is
 * what makes parsed-value comparison the single deciding check for JSON.
 */

/** Balanced `{...}` / `[...]` starting at `start`, or null. String-aware. */
export function balancedSlice(text: string, start: number): string | null {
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

export function deepEqual(left: unknown, right: unknown): boolean {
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

/** Parse a value, or return `undefined` when it is not valid JSON. */
function parseJsonValue(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/**
 * True when both texts parse as JSON and mean exactly the same thing. Key order is
 * ignored (JSON objects are unordered); arrays and values are compared deeply. Numbers
 * are compared as numbers, so `1.50` and `1.5` count as the same value.
 */
export function sameJsonValue(before: string, after: string): boolean {
  if (before === after) return true;
  const left = parseJsonValue(before);
  if (left === undefined) return false;
  const right = parseJsonValue(after);
  if (right === undefined) return false;
  return deepEqual(left, right);
}

/** Every JSON object/array in `text` that parses, as parsed values. */
export function jsonValuesIn(text: string): { source: string; value: unknown }[] {
  const found: { source: string; value: unknown }[] = [];
  let index = 0;
  while (index < text.length) {
    const char = text[index];
    if (char !== '{' && char !== '[') {
      index += 1;
      continue;
    }
    const slice = balancedSlice(text, index);
    if (slice === null) {
      index += 1;
      continue;
    }
    const value = parseJsonValue(slice);
    if (value !== undefined) found.push({ source: slice, value });
    index += slice.length;
  }
  return found;
}

/**
 * True when `candidate` still contains `before`'s JSON meaning, even if its whitespace
 * changed. This is the deciding check for a JSON payload: any candidate block whose
 * parsed value equals the original's value satisfies it.
 *
 * A span that is not JSON returns false, so the caller keeps its verbatim requirement.
 */
export function jsonBlockSurvives(
  before: string,
  candidateValues: readonly unknown[],
): boolean {
  const original = parseJsonValue(before);
  // NaN is a legal JSON value only via null; treat a missing parse as "not JSON".
  if (original === undefined) return false;
  return candidateValues.some((value) => deepEqual(original, value));
}
