export type TargetModel = 'chatgpt' | 'claude' | 'gemini' | 'generic';

export type OptimizationMode = 'clarify' | 'concise' | 'structured';

export type OptimizationRequest = {
  prompt: string;
  targetModel: TargetModel;
  mode: OptimizationMode;
};

/** How a token total was produced. `estimated` must never be presented as exact. */
export type TokenCountMethod = 'provider_reported' | 'estimated';

export type ValidationStatus = 'passed' | 'warnings' | 'failed';

/**
 * Shape the future backend must return. Every numeric field is nullable because a
 * prompt optimizer must be able to say "I don't have that number" instead of guessing.
 */
export type OptimizationResult = {
  optimizedPrompt: string;
  originalTokenCount: number | null;
  optimizedTokenCount: number | null;
  tokensSaved: number | null;
  reductionPercent: number | null;
  tokenCountMethod: TokenCountMethod | null;
  validationStatus: ValidationStatus;
  validationIssues: string[];
  changeSummary: string[];
  /** Instructions, facts, and formats the service confirmed are still intact. */
  preservedRequirements: string[];
  /**
   * True when the service returned the user's exact original prompt because the
   * rewrite would have dropped a protected detail. Nothing was saved in that case, so
   * the UI must not present it as an optimization.
   */
  fallbackUsed: boolean;
};

/**
 * The contract the UI codes against. This phase ships only a service that refuses
 * requests, so no prompt ever leaves the browser.
 */
export interface OptimizationService {
  optimize(request: OptimizationRequest): Promise<OptimizationResult>;
}
