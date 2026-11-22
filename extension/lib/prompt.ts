import type { OptimizationMode, TargetModel } from '@/types/optimization';

/** Single source of truth for the editor limit; raise it when the backend supports more. */
export const PROMPT_MAX_CHARS = 8000;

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
