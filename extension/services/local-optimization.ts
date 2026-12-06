/**
 * The `OptimizationService` backed by the local rule engine.
 *
 * No network, no API key, no cost, and no prompt leaving the device. This is the
 * zero-budget path and the fallback for hardware that cannot run local inference.
 *
 * It satisfies the same contract as the HTTP service, so the UI does not need to know
 * which one it is talking to. The difference the user must be told about is the token
 * method: this path only ever produces an `estimated` count from a character heuristic,
 * never a provider-reported one.
 */

import { estimateTokens, optimizeLocally } from '@/lib/rules';
import type {
  OptimizationRequest,
  OptimizationResult,
  OptimizationService,
} from '@/types/optimization';

export type LocalOptimizationOptions = {
  /**
   * Called with the warning text when the engine kept the original prompt because a
   * rewrite would have dropped content. Lets the UI surface it rather than hiding it.
   */
  onWarning?: (message: string) => void;
};

export function createLocalOptimizationService(
  { onWarning }: LocalOptimizationOptions = {},
): OptimizationService {
  return {
    async optimize(request: OptimizationRequest): Promise<OptimizationResult> {
      const outcome = optimizeLocally(request.prompt, request.mode);

      for (const warning of outcome.warnings) {
        onWarning?.(warning);
      }

      // The local estimator is a character heuristic tuned for English prose. It is
      // only meaningful for a ChatGPT target, so Claude, Gemini and generic targets
      // get no numbers at all rather than a heuristic presented as their count.
      const countable = request.targetModel === 'chatgpt';
      const originalTokenCount = countable ? estimateTokens(request.prompt) : null;
      const optimizedTokenCount = countable ? estimateTokens(outcome.optimizedPrompt) : null;
      const tokensSaved =
        originalTokenCount !== null && optimizedTokenCount !== null
          ? originalTokenCount - optimizedTokenCount
          : null;
      const reductionPercent =
        tokensSaved !== null && originalTokenCount !== null && originalTokenCount > 0
          ? Math.round((tokensSaved / originalTokenCount) * 1000) / 10
          : null;

      return {
        optimizedPrompt: outcome.optimizedPrompt,
        originalTokenCount,
        optimizedTokenCount,
        tokensSaved,
        reductionPercent,
        // Never "provider_reported": no provider was involved. The heuristic above is
        // an approximation and the UI must label it as one.
        tokenCountMethod: countable ? 'estimated' : null,
        // The engine verified that no number, constraint word, URL or code span was
        // lost, so a clean run genuinely passed a check.
        validationStatus:
          outcome.warnings.length > 0 && outcome.changeSummary.length === 0
            ? 'warnings'
            : 'passed',
        validationIssues: outcome.warnings,
        changeSummary: outcome.changeSummary,
        preservedRequirements: outcome.preservedRequirements,
        // The local engine returns the original text when verification fails, and says
        // so in a warning starting "Kept the original" or "...the original was kept".
        // Surfacing that as a fallback keeps both engines telling the same story.
        fallbackUsed: outcome.warnings.some(
          (warning) =>
            warning.startsWith('Kept the original') || warning.includes('original was kept'),
        ),
      };
    },
  };
}
