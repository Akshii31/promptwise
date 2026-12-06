import { useCallback, useRef, useState } from 'react';
import {
  OptimizationRequestError,
  OptimizationUnavailableError,
  OPTIMIZATION_UNAVAILABLE_MESSAGE,
} from '@/services/optimization';
import type {
  OptimizationRequest,
  OptimizationResult,
  OptimizationService,
} from '@/types/optimization';

/**
 * `unavailable`  — the service could not be reached (network, timeout, provider down).
 * `request`      — the service understood the request and refused it (auth, limits, input).
 * `failed`       — an unexpected error the UI should not try to explain.
 *
 * The distinction matters because only some of them are worth a "Try again" button, and
 * a signed-out user needs a sign-in prompt rather than a retry loop.
 */
export type OptimizerErrorKind = 'unavailable' | 'request' | 'failed';

export type OptimizerState =
  | { status: 'idle' }
  | { status: 'loading'; request: OptimizationRequest }
  | {
      status: 'error';
      kind: OptimizerErrorKind;
      message: string;
      retryable: boolean;
      requiresSignIn: boolean;
      /** The backend's error code, when it sent one. Drives the heading. */
      code?: string;
    }
  | { status: 'success'; request: OptimizationRequest; result: OptimizationResult };

const GENERIC_ERROR_MESSAGE = 'Something went wrong while optimizing. Please try again.';

type UseOptimizerOptions = {
  service: OptimizationService;
  /** Called when the API reports the session is no longer valid. */
  onUnauthorized?: () => void;
};

/**
 * Owns the optimize state machine: one request in flight at a time and explicit error
 * states. Prompts live only in this component state and in the request itself.
 */
export function useOptimizer({ service, onUnauthorized }: UseOptimizerOptions) {
  const [state, setState] = useState<OptimizerState>({ status: 'idle' });
  const inFlight = useRef(false);

  const optimize = useCallback(
    async (request: OptimizationRequest) => {
      if (inFlight.current) return;

      inFlight.current = true;
      setState({ status: 'loading', request });

      try {
        const result = await service.optimize(request);
        setState({ status: 'success', request, result });
      } catch (error) {
        if (error instanceof OptimizationRequestError) {
          const requiresSignIn = error.code === 'unauthorized';
          if (requiresSignIn) onUnauthorized?.();
          setState({
            status: 'error',
            kind: 'request',
            message: error.message,
            retryable: error.retryable,
            requiresSignIn,
            // Kept so the heading can be as specific as the body: a monthly allowance
            // is not the same problem as sending too fast.
            code: error.code,
          });
        } else if (error instanceof OptimizationUnavailableError) {
          setState({
            status: 'error',
            kind: 'unavailable',
            message: error.message || OPTIMIZATION_UNAVAILABLE_MESSAGE,
            retryable: true,
            requiresSignIn: false,
          });
        } else {
          setState({
            status: 'error',
            kind: 'failed',
            message: GENERIC_ERROR_MESSAGE,
            retryable: true,
            requiresSignIn: false,
          });
        }
      } finally {
        inFlight.current = false;
      }
    },
    [service, onUnauthorized],
  );

  const reset = useCallback(() => {
    if (inFlight.current) return;
    setState({ status: 'idle' });
  }, []);

  return { state, optimize, reset };
}

/** Title for an error state, kept out of the component so it is easy to test. */
export function errorTitle(
  kind: OptimizerErrorKind,
  requiresSignIn: boolean,
  code?: string,
): string {
  if (requiresSignIn) return 'Session expired';
  // The three 429 cases need different headings, because the next step differs.
  if (code === 'quota_exceeded') return 'Monthly allowance used';
  if (code === 'global_quota_exceeded') return 'Service capacity reached';
  if (code === 'rate_limited') return 'Too many requests';
  if (kind === 'unavailable') return 'Optimization unavailable';
  if (kind === 'request') return 'Could not optimize this prompt';
  return 'Optimization failed';
}
