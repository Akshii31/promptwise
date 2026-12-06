import type { OptimizationResult } from '@/types/optimization';

/** Test-only fixture: the production service never returns a result yet. */
export function makeOptimizationResult(
  overrides: Partial<OptimizationResult> = {},
): OptimizationResult {
  return {
    optimizedPrompt: 'Summarize the attached report in five bullet points.',
    originalTokenCount: 24,
    optimizedTokenCount: 18,
    tokensSaved: 6,
    reductionPercent: 25,
    tokenCountMethod: 'provider_reported',
    validationStatus: 'passed',
    validationIssues: [],
    changeSummary: ['Removed duplicated instructions.'],
    preservedRequirements: ['Keep the five-bullet output format.'],
    fallbackUsed: false,
    ...overrides,
  };
}
