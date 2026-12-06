import { useCallback, useEffect, useRef, useState } from 'react';
import type { AuthState } from '@/services/auth-state';
import {
  onStateChanged,
  readInitial,
  requestSignIn,
  requestSignOut,
} from '@/services/session';

export type UseSession = {
  state: AuthState;
  /** False when this build has no Firebase config, so cloud mode cannot work at all. */
  configured: boolean;
  /** A request of this kind is in flight. Used to disable buttons and show progress. */
  isWorking: boolean;
  signIn: () => Promise<AuthState>;
  signOut: () => Promise<AuthState>;
};

/**
 * The authentication state for one surface.
 *
 * The background worker owns the session; this hook mirrors it. Both the popup and
 * the side panel call this, which is why they always agree.
 *
 * `configured` starts optimistic and is corrected by the worker's first reply. It only
 * gates whether cloud mode is offered at all; the authoritative session state always
 * comes from the worker.
 *
 * `isWorking` guards against a second click while a request is in flight. The worker
 * also de-duplicates concurrent sign-ins, so a click in both surfaces at once still
 * opens only one OAuth window.
 */
export function useSession(): UseSession {
  const [state, setState] = useState<AuthState>({ status: 'initializing' });
  const [configured, setConfigured] = useState(true);
  const [isWorking, setIsWorking] = useState(false);
  const working = useRef(false);

  useEffect(() => {
    let active = true;

    // Broadcasts from the worker, including the sign-in that another surface started.
    const unsubscribe = onStateChanged((next) => {
      if (active) setState(next);
    });

    // The initial read: a reopened popup must reflect the session that already exists.
    void readInitial().then((reply) => {
      if (!active) return;
      setState(reply.state);
      setConfigured(reply.configured);
    });

    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  const run = useCallback(
    async (action: () => Promise<AuthState>): Promise<AuthState> => {
      if (working.current) {
        // A second click must not start a second OAuth flow.
        return state;
      }
      working.current = true;
      setIsWorking(true);
      try {
        const next = await action();
        setState(next);
        return next;
      } finally {
        working.current = false;
        setIsWorking(false);
      }
    },
    [state],
  );

  return {
    state,
    configured,
    isWorking,
    signIn: () => run(requestSignIn),
    signOut: () => run(requestSignOut),
  };
}
