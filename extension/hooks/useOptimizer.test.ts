import { describe, expect, it } from 'vitest';
import { errorTitle } from '@/hooks/useOptimizer';

/**
 * The heading is the first thing a user reads, so it has to say which of the three
 * 429 limits they hit. "Too many requests" is only correct for the burst limit; the
 * two monthly limits need headings that make clear that waiting a moment won't help.
 */
describe('errorTitle', () => {
  it('names the monthly allowance rather than a generic limit', () => {
    expect(errorTitle('request', false, 'quota_exceeded')).toBe('Monthly allowance used');
  });

  it('names the service-wide cap rather than the user allowance', () => {
    expect(errorTitle('request', false, 'global_quota_exceeded')).toBe(
      'Service capacity reached',
    );
  });

  it('keeps the burst limit as a request-rate problem', () => {
    expect(errorTitle('request', false, 'rate_limited')).toBe('Too many requests');
  });

  it('gives the three limit headings distinct text', () => {
    const titles = ['quota_exceeded', 'global_quota_exceeded', 'rate_limited'].map((code) =>
      errorTitle('request', false, code),
    );
    expect(new Set(titles).size).toBe(3);
  });

  it('prefers the session heading when the user is signed out', () => {
    // A 401 that also carried a limit code must still read as an auth problem.
    expect(errorTitle('request', true, 'quota_exceeded')).toBe('Session expired');
  });

  it('falls back to the kind when no code is present', () => {
    expect(errorTitle('unavailable', false)).toBe('Optimization unavailable');
    expect(errorTitle('request', false)).toBe('Could not optimize this prompt');
    expect(errorTitle('failed', false)).toBe('Optimization failed');
  });

  it('does not show a limit heading for a code it does not recognise', () => {
    expect(errorTitle('request', false, 'validation_error')).toBe(
      'Could not optimize this prompt',
    );
  });
});
