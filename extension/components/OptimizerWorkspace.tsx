import { useState } from 'react';
import { useOptimizer } from '@/hooks/useOptimizer';
import { isBlankPrompt } from '@/lib/prompt';
import type {
  OptimizationMode,
  OptimizationService,
  TargetModel,
} from '@/types/optimization';
import { ErrorNotice } from './ErrorNotice';
import { ModeSelector } from './ModeSelector';
import { ModelSelector } from './ModelSelector';
import { OpenSidePanelButton } from './OpenSidePanelButton';
import { OptimizeButton } from './OptimizeButton';
import { PromptEditor } from './PromptEditor';
import { ResultsView } from './ResultsView';

type OptimizerWorkspaceProps = {
  surface?: 'popup' | 'sidepanel';
  /** Injected for tests; production uses the service that reports unavailability. */
  service?: OptimizationService;
};

export function OptimizerWorkspace({ surface = 'popup', service }: OptimizerWorkspaceProps) {
  const [prompt, setPrompt] = useState('');
  const [targetModel, setTargetModel] = useState<TargetModel>('chatgpt');
  const [mode, setMode] = useState<OptimizationMode>('clarify');
  const [validationError, setValidationError] = useState<string | null>(null);

  const { state, optimize, reset } = useOptimizer({ service });

  const isLoading = state.status === 'loading';
  const isPromptEmpty = isBlankPrompt(prompt);

  const handleSubmit = () => {
    if (isBlankPrompt(prompt)) {
      setValidationError('Enter a prompt to optimize.');
      return;
    }

    setValidationError(null);
    void optimize({ prompt: prompt.trim(), targetModel, mode });
  };

  if (state.status === 'success') {
    return (
      <ResultsView
        originalPrompt={state.request.prompt}
        result={state.result}
        onOptimizeAnother={reset}
      />
    );
  }

  return (
    <div className="flex flex-1 flex-col gap-3">
      <header>
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-[11px] font-medium uppercase tracking-[0.14em] text-brand">
              Prompt optimizer
            </p>
            <h1
              className={`mt-1 font-semibold leading-snug tracking-tight ${
                surface === 'popup' ? 'text-lg' : 'text-2xl'
              }`}
            >
              Make your prompt shorter and clearer
            </h1>
          </div>
          {surface === 'popup' ? <OpenSidePanelButton /> : null}
        </div>
        <p className="mt-1.5 text-[12px] leading-relaxed text-ink-muted">
          Choose a target model and a mode, then optimize. Meaning stays; wasted tokens go.
        </p>
      </header>

      <PromptEditor
        value={prompt}
        onChange={(nextValue) => {
          setPrompt(nextValue);
          if (validationError) setValidationError(null);
        }}
        onClear={() => {
          setPrompt('');
          setValidationError(null);
        }}
        error={validationError}
        disabled={isLoading}
      />

      <ModelSelector value={targetModel} onChange={setTargetModel} disabled={isLoading} />
      <ModeSelector value={mode} onChange={setMode} disabled={isLoading} />

      <div className="flex flex-col gap-2">
        <OptimizeButton onClick={handleSubmit} disabled={isPromptEmpty} loading={isLoading} />

        {state.status === 'error' ? (
          <ErrorNotice
            title={
              state.kind === 'unavailable' ? 'Optimization unavailable' : 'Optimization failed'
            }
            message={state.message}
            onRetry={handleSubmit}
          />
        ) : null}

        <p className="text-[10px] leading-relaxed text-ink-muted">
          PromptWise does not save prompts. Everything in this build stays in this panel.
        </p>
      </div>
    </div>
  );
}
