/**
 * The editor limit, kept in step with the backend.
 *
 * `PROMPT_MAX_CHARS` lives in `lib/prompt.ts`; the backend enforces its own
 * `MAX_INPUT_CHARS` (default 4000). If they drift, the editor accepts prompts the API
 * rejects with a 422. These tests read the Python default straight from the source so
 * the mismatch cannot come back silently.
 *
 * The path is resolved from the working directory (Vitest runs from `extension/`)
 * because `import.meta.url` is not a file URL under jsdom.
 */
import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PROMPT_MAX_CHARS } from '../lib/prompt';

const BACKEND_CONFIG = resolve(process.cwd(), '../backend/app/core/config.py');

function backendDefaultInputChars(): number {
  const source = readFileSync(BACKEND_CONFIG, 'utf8');
  const match = source.match(/max_input_chars:\s*int\s*=\s*(\d+)/);
  if (!match?.[1]) throw new Error('Could not find max_input_chars default in backend config.');
  return Number(match[1]);
}

describe('prompt length limit', () => {
  it('matches the backend MAX_INPUT_CHARS default', () => {
    expect(existsSync(BACKEND_CONFIG)).toBe(true);
    expect(PROMPT_MAX_CHARS).toBe(backendDefaultInputChars());
  });

  it('is a positive, reasonable limit', () => {
    expect(PROMPT_MAX_CHARS).toBeGreaterThan(0);
    expect(PROMPT_MAX_CHARS).toBeLessThanOrEqual(100_000);
  });
});
