import { useState } from 'react';
import { errorTitle, useOptimizer } from '@/hooks/useOptimizer';
import { useSession, type UseSession } from '@/hooks/useSession';
import { engineCopy, resolveEngine, type Engine } from '@/lib/engine';
import { loadEnginePreference, saveEnginePreference } from '@/lib/engine-preference';
import { isBlankPrompt } from '@/lib/prompt';
import { createLocalOptimizationService } from '@/services/local-optimization';
import { createHttpOptimizationService } from '@/services/optimization';
import { requestToken } from '@/services/session';
import type {
  OptimizationMode,
  OptimizationService,
  TargetModel,
} from '@/types/optimization';
import { EngineToggle } from './EngineToggle';
import { ErrorNotice } from './ErrorNotice';
import { ModeSelector } from './ModeSelector';
import { ModelSelector } from './ModelSelector';
import { OpenSidePanelButton } from './OpenSidePanelButton';
import { OptimizeButton } from './OptimizeButton';
import { PromptEditor } from './PromptEditor';
import { ResultsView } from './ResultsView';
import { SignInPanel } from './SignInPanel';

export type Surface = 'popup' | 'sidepanel';

type OptimizerViewProps = {
  surface: Surface;
  service: OptimizationService;
  session: UseSession;
  engine: Engine;
  onEngineChange: (engine: Engine) => void;
  /** False in a build with no cloud configuration, which disables that option. */
  cloudAvailable: boolean;
};

/**
 * The optimizer: editor → request → results.
 *
 * Prompt text lives in this component's state only. It is not written to storage, and
 * it is cleared when the user clears it or starts another prompt.
 */
export function OptimizerView({
  surface,
  service,
  session,
  engine,
  onEngineChange,
  cloudAvailable,
}: OptimizerViewProps) {
  const [prompt, setPrompt] = useState('');
  const [targetModel, setTargetModel] = useState<TargetModel>('chatgpt');
  const [mode, setMode] = useState<OptimizationMode>('clarify');
  const [validationError, setValidationError] = useState<string | null>(null);

  const { state, optimize, reset } = useOptimizer({
    service,
    onUnauthorized: () => {
      void session.signOut();
    },
  });

  const isLoading = state.status === 'loading';
  const isPromptEmpty = isBlankPrompt(prompt);
  const copy = engineCopy(engine);
  // Signing out is meaningless offline, and a signed-in user switching engines should
  // not be signed out behind their back.
  const showIdentity = engine === 'service' && session.configured;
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
        engineBadge={copy.badge}
      />
    );
  }

  return (
    <div className="flex flex-1 flex-col gap-3">
      <header>
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-[0.14em] text-brand">
              Prompt optimizer
              {copy.badge ? (
                <span className="rounded-full bg-brand-soft px-1.5 py-0.5 text-[9px] tracking-normal text-brand ring-1 ring-brand/30">
                  {copy.badge}
                </span>
              ) : null}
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

      {showIdentity ? (
        <div className="flex items-center justify-between gap-2 text-[10px] text-ink-muted">
          {session.state.status === 'signed-in' ? (
            <>
              <span className="flex min-w-0 items-center gap-1.5">
                <span
                  aria-hidden="true"
                  className="h-1.5 w-1.5 shrink-0 rounded-full bg-success"
                />
                <span className="truncate">
                  {session.state.user.email ?? session.state.user.displayName ?? 'Signed in'}
                </span>
              </span>
              <span className="shrink-0 text-[9px] uppercase tracking-[0.1em] text-ink-muted/70">
                Verified
              </span>
              <button
                type="button"
                onClick={() => void session.signOut()}
                disabled={session.isWorking}
                className="shrink-0 font-medium underline-offset-2 hover:text-ink hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand disabled:opacity-50"
              >
                Sign out
              </button>
            </>
          ) : (
            <span className="truncate">
              {session.state.status === 'initializing'
                ? 'Checking your session…'
                : 'Not signed in'}
            </span>
          )}
        </div>
      ) : null}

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
      <EngineToggle
        value={engine}
        onChange={onEngineChange}
        cloudAvailable={cloudAvailable}
        disabled={isLoading}
      />

      <div className="flex flex-col gap-2">
        <OptimizeButton onClick={handleSubmit} disabled={isPromptEmpty} loading={isLoading} />

        {state.status === 'error' ? (
          <ErrorNotice
            title={errorTitle(state.kind, state.requiresSignIn, state.code)}
            message={state.message}
            onRetry={state.retryable && !state.requiresSignIn ? handleSubmit : undefined}
          />
        ) : null}

        <p className="text-[10px] leading-relaxed text-ink-muted">{copy.privacyNote}</p>
      </div>
    </div>
  );
}

type OptimizerWorkspaceProps = {
  surface?: Surface;
  /**
   * Injected by tests and by any future non-HTTP caller. In production the service
   * posts to the API origin with the signed-in user's ID token.
   */
  service?: OptimizationService;
};

/**
 * Engine selection → session gate → `OptimizerView`.
 *
 * The offline engine needs no account, so choosing it bypasses the sign-in gate
 * entirely: that is what makes the extension usable at zero cost. The cloud engine
 * still requires a session, and the sign-in panel offers the offline switch as an
 * alternative rather than a dead end.
 */
export function OptimizerWorkspace({ surface = 'popup', service }: OptimizerWorkspaceProps) {
  const session = useSession();
  const [preference, setPreference] = useState<Engine | null>(loadEnginePreference);

  // An injected service means the cloud path is available regardless of build config.
  const cloudAvailable = service !== undefined || session.configured;
  const engine = resolveEngine(preference, cloudAvailable);

  const changeEngine = (next: Engine) => {
    setPreference(next);
    saveEnginePreference(next);
  };

  if (session.state.status === 'initializing' && engine === 'service') {
    return (
      <div className="flex flex-1 flex-col gap-3">
        <p role="status" className="text-[11px] text-ink-muted">
          Checking your session…
        </p>
      </div>
    );
  }

  if (
    engine === 'service' &&
    session.state.status !== 'signed-in' &&
    session.state.status !== 'initializing'
  ) {
    return (
      <div className="flex flex-1 flex-col gap-3">
        <SignInPanel
          state={session.state}
          configured={session.configured}
          isWorking={session.isWorking}
          onSignIn={() => void session.signIn()}
          onUseOffline={() => changeEngine('local')}
        />
      </div>
    );
  }

  const activeService =
    engine === 'local'
      ? createLocalOptimizationService()
      : (service ??
        createHttpOptimizationService({
          getToken: requestToken,
        }));

  return (
    <OptimizerView
      surface={surface}
      service={activeService}
      session={session}
      engine={engine}
      onEngineChange={changeEngine}
      cloudAvailable={cloudAvailable}
    />
  );
}
