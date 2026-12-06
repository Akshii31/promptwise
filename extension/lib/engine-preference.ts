/**
 * Remembers which engine the user chose.
 *
 * This is a UI preference, not prompt data: the value is either `service` or `local` and
 * nothing else is ever written. It is persisted because the popup is destroyed every
 * time it loses focus, so an in-memory choice would be lost constantly.
 *
 * Every access is guarded. A browser with storage disabled or full must get the default
 * engine, not a thrown exception that blanks the panel.
 */

import type { Engine } from './engine';

const STORAGE_KEY = 'promptwise.engine';

/** The stored preference, or null when the user has never chosen one. */
export function loadEnginePreference(): Engine | null {
  try {
    const stored = globalThis.localStorage?.getItem(STORAGE_KEY);
    return stored === 'local' || stored === 'service' ? stored : null;
  } catch {
    return null;
  }
}

export function saveEnginePreference(engine: Engine): void {
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, engine);
  } catch {
    // Storage unavailable: the choice applies to this open panel only.
  }
}
