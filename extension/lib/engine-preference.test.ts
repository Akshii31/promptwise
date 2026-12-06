import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadEnginePreference, saveEnginePreference } from '@/lib/engine-preference';

afterEach(() => {
  globalThis.localStorage?.clear();
  vi.restoreAllMocks();
});

describe('engine preference', () => {
  it('returns null when nothing has been stored', () => {
    expect(loadEnginePreference()).toBeNull();
  });

  it('round-trips each engine', () => {
    saveEnginePreference('local');
    expect(loadEnginePreference()).toBe('local');

    saveEnginePreference('service');
    expect(loadEnginePreference()).toBe('service');
  });

  it('ignores a corrupted value instead of trusting it', () => {
    globalThis.localStorage.setItem('promptwise.engine', 'something-else');

    expect(loadEnginePreference()).toBeNull();
  });

  it('never stores prompt text', () => {
    saveEnginePreference('local');

    // Guard against a future edit that widens what is written.
    const written = globalThis.localStorage.getItem('promptwise.engine');
    expect(written).toBe('local');
    expect(Object.keys(globalThis.localStorage)).toEqual(['promptwise.engine']);
  });

  it('falls back to null when storage throws on read', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('storage disabled');
    });

    expect(loadEnginePreference()).toBeNull();
  });

  it('does not throw when storage throws on write', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota exceeded');
    });

    expect(() => saveEnginePreference('local')).not.toThrow();
  });
});
