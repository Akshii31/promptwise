import { useCallback, useRef, useState } from 'react';
import {
  OptimizationUnavailableError,
  unavailableOptimizationService,
} from '@/services/optimization';
import type {
  OptimizationRequest,
  OptimizationResult,
  OptimizationService,
} from '@/types/optimization';

export type OptimizerErrorKind = 'unavailable' | 'failed';

export type OptimizerState =
  | { status: 'idle' }
  | { status: 'loading'; request: OptimizationRequest }
  | { status: 'error'; kind: OptimizerErrorKind; message: string }
  | { status: 'success'; request: OptimizationRequest; result: OptimizationResult };

const GENERIC_ERROR_MESSAGE = 'Something went wrong while optimizing. Please try again.';

type UseOptimizerOptions = {
  service?: OptimizationService;
};

/**
 * Owns the optimize state machine: one request in flight at a time and explicit error
 * states. Prompts live only in this component state.
 */
export function useOptimizer({ service = unavailableOptimizationService }: UseOptimizerOptions = {}) {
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
        const unavailable = error instanceof OptimizationUnavailableError;
        setState({
          status: 'error',
          kind: unavailable ? 'unavailable' : 'failed',
          message: unavailable ? error.message : GENERIC_ERROR_MESSAGE,
        });
      } finally {
        inFlight.current = false;
      }
    },
    [service],
  );

  const reset = useCallback(() => {
    if (inFlight.current) return;
    setState({ status: 'idle' });
  }, []);

  return { state, optimize, reset };
}
