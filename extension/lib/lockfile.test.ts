/**
 * A lockfile-shaped payload must still minify.
 *
 * This fixture is generated here, not committed: 5,000+ lines of nested objects, quoted
 * version strings, quoted numeric-looking strings ("0", "1"), integrity hashes and URLs.
 * It is the shape most likely to trip a text-based check, because the values are dense
 * with characters that various guards look for.
 */
import { describe, expect, it } from 'vitest';
import { optimizeLocally } from '@/lib/rules';

function lockfilePackage(index: number): Record<string, unknown> {
  const name = `@scope/pkg-${index}`;
  return {
    version: `${1 + (index % 5)}.${index % 10}.${index % 7}`,
    resolved: `https://registry.npmjs.org/${name}/-/${index}.tgz`,
    integrity: `sha512-${'A'.repeat(20)}${index.toString(36).padStart(6, '0')}=`,
    license: 'MIT',
    dependencies: { alpha: '0', beta: '1', gamma: '^2.0.0', delta: '~3.1.4' },
    devDependencies: index % 3 === 0 ? { ts: '5.6.0' } : {},
    engines: { node: '>=18' },
    peerDependenciesMeta: index % 4 === 0 ? { react: { optional: true } } : {},
  };
}

function makeLockfile(): string {
  const packages: Record<string, unknown> = {
    '': {
      name: 'promptwise',
      version: '1.0.0',
      dependencies: { alpha: '0', beta: '1' },
    },
  };
  for (let index = 0; index < 300; index += 1) {
    packages[`node_modules/@scope/pkg-${index}`] = lockfilePackage(index);
  }
  return JSON.stringify(
    { name: 'promptwise', version: '1.0.0', lockfileVersion: 3, requires: true, packages },
    null,
    2,
  );
}

describe('npm lockfile-shaped JSON', () => {
  const json = makeLockfile();

  it('is at least 5,000 lines before minification', () => {
    expect(json.split('\n').length).toBeGreaterThan(5000);
  });

  it('minifies and saves tokens', () => {
    const prompt = `Please review this lockfile and tell me if any integrity hash is malformed.\n\n${json}`;
    const result = optimizeLocally(prompt, 'concise');

    expect(result.warnings.join(' ')).not.toMatch(/Kept the original|No safe savings/);
    // Whitespace is all that goes, so the saving is real but bounded: assert a clear
    // reduction rather than an impossible one.
    expect(result.optimizedPrompt.length).toBeLessThan(prompt.length * 0.8);
    expect(result.changeSummary.join(' ')).toMatch(/Minified pasted JSON/);

    // The values must still be identical; only whitespace may be gone.
    const start = result.optimizedPrompt.indexOf('{');
    const end = result.optimizedPrompt.lastIndexOf('}');
    const minified = result.optimizedPrompt.slice(start, end + 1);
    expect(JSON.parse(minified)).toEqual(JSON.parse(json));
  });

  it('keeps quoted numeric-looking strings exactly as written', () => {
    const prompt = `Check this: ${json}`;
    const { optimizedPrompt } = optimizeLocally(prompt, 'concise');

    expect(optimizedPrompt).toContain('"alpha":"0"');
    expect(optimizedPrompt).toContain('"beta":"1"');
  });
});
