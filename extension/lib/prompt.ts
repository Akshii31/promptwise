import type { OptimizationMode, TargetModel } from '@/types/optimization';

/**
 * Single source of truth for the editor limit on this side.
 *
 * This MUST equal the backend's `MAX_INPUT_CHARS` default (4000). The API rejects
 * anything longer with a 422, so an editor limit above it lets a user paste a prompt
 * that can never be submitted. `test/limits.test.ts` parses the backend config and
 * fails if the two drift apart.
 *
 * To raise it, change both: this constant and `MAX_INPUT_CHARS` in
 * `backend/app/core/config.py` (and the deployed environment variable).
 */
export const PROMPT_MAX_CHARS = 4000;

export type TargetModelOption = {
  id: TargetModel;
  label: string;
  vendor: string;
};

export const TARGET_MODEL_OPTIONS: readonly TargetModelOption[] = [
  { id: 'chatgpt', label: 'ChatGPT', vendor: 'OpenAI' },
  { id: 'claude', label: 'Claude', vendor: 'Anthropic' },
  { id: 'gemini', label: 'Gemini', vendor: 'Google' },
  { id: 'generic', label: 'Generic LLM', vendor: 'Any model' },
];

export type OptimizationModeOption = {
  id: OptimizationMode;
  label: string;
  description: string;
};

export const OPTIMIZATION_MODE_OPTIONS: readonly OptimizationModeOption[] = [
  {
    id: 'clarify',
    label: 'Clarify',
    description: 'Improve clarity and remove ambiguity.',
  },
  {
    id: 'concise',
    label: 'Concise',
    description: 'Remove unnecessary wording and reduce tokens while preserving intent.',
  },
  {
    id: 'structured',
    label: 'Structured',
    description: 'Organize complicated instructions into clear sections.',
  },
];

export function isBlankPrompt(value: string): boolean {
  return value.trim().length === 0;
}

export function countCharacters(value: string): number {
  return value.length;
}

export function clampToMaxCharacters(value: string, maxLength = PROMPT_MAX_CHARS): string {
  return value.length > maxLength ? value.slice(0, maxLength) : value;
}

const DEFAULT_TARGET_MODEL: TargetModelOption = {
  id: 'generic',
  label: 'Generic LLM',
  vendor: 'Any model',
};

const DEFAULT_OPTIMIZATION_MODE: OptimizationModeOption = {
  id: 'clarify',
  label: 'Clarify',
  description: 'Improve clarity and remove ambiguity.',
};

export function getTargetModelOption(id: TargetModel): TargetModelOption {
  return TARGET_MODEL_OPTIONS.find((option) => option.id === id) ?? DEFAULT_TARGET_MODEL;
}

export function getOptimizationModeOption(id: OptimizationMode): OptimizationModeOption {
  return OPTIMIZATION_MODE_OPTIONS.find((option) => option.id === id) ?? DEFAULT_OPTIMIZATION_MODE;
}
