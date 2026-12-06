/**
 * The engine disclosure copy.
 *
 * These tests exist because a wrong word here is a false privacy claim shown to the
 * user. They assert what each note must and must not say, not its exact wording.
 */
import { describe, expect, it } from 'vitest';
import { engineCopy, resolveEngine } from '@/lib/engine';

describe('engineCopy', () => {
  it('never claims an offline prompt is sent anywhere', () => {
    const { privacyNote } = engineCopy('local');

    expect(privacyNote).not.toMatch(/sent to/i);
    expect(privacyNote).not.toMatch(/we send/i);
    expect(privacyNote).not.toMatch(/server/i);
  });

  it('says an offline prompt never leaves the device', () => {
    const { privacyNote } = engineCopy('local');

    expect(privacyNote).toMatch(/never leaves this device/i);
  });

  it('labels offline token counts as estimates', () => {
    // The local path can only estimate; the note must not imply a real count.
    expect(engineCopy('local').privacyNote).toMatch(/estimate/i);
  });

  it('marks the offline engine with a badge and the hosted one without', () => {
    expect(engineCopy('local').badge).toMatch(/offline/i);
    expect(engineCopy('service').badge).toBeNull();
  });

  it('states that the hosted engine sends the prompt, without claiming storage', () => {
    const { privacyNote } = engineCopy('service');

    expect(privacyNote).toMatch(/sent to the PromptWise service/i);
    expect(privacyNote).toMatch(/not stored/i);
  });

  it('always returns a non-empty note for both engines', () => {
    for (const engine of ['service', 'local'] as const) {
      expect(engineCopy(engine).privacyNote.trim().length).toBeGreaterThan(0);
    }
  });
});

describe('resolveEngine', () => {
  it('honours an explicit offline choice even when the cloud is configured', () => {
    expect(resolveEngine('local', true)).toBe('local');
  });

  it('runs offline when the build has no cloud configuration', () => {
    // Otherwise the user is shown a sign-in button that can never succeed.
    expect(resolveEngine(null, false)).toBe('local');
  });

  it('defaults to the cloud service when it is configured', () => {
    expect(resolveEngine(null, true)).toBe('service');
  });

  it('does not let an unconfigured build force the cloud engine', () => {
    expect(resolveEngine('service', false)).toBe('local');
  });
});
