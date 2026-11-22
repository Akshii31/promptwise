import type { OptimizationService } from '@/types/optimization';

export const OPTIMIZATION_UNAVAILABLE_MESSAGE =
  'The optimization service is not connected yet, so your prompt was not sent anywhere. A later build adds the backend.';

export class OptimizationUnavailableError extends Error {
  constructor(message = OPTIMIZATION_UNAVAILABLE_MESSAGE) {
    super(message);
    this.name = 'OptimizationUnavailableError';
  }
}

/**
 * There is deliberately no network call here. Until the backend phase lands, the UI
 * must report that optimization is unavailable rather than invent a result.
 */
export const unavailableOptimizationService: OptimizationService = {
  async optimize() {
    throw new OptimizationUnavailableError();
  },
};
