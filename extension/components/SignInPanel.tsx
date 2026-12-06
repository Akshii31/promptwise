import type { AuthState } from '@/services/auth-state';
import { AUTH_ERROR_TITLES, isBackendFailure, isRetryable } from '@/services/auth-state';

type SignInPanelProps = {
  /** Never `signed-in`: this panel is only mounted while signed out or failed. */
  state: Extract<AuthState, { status: 'signed-out' | 'signing-in' | 'error' }>;
  configured: boolean;
  isWorking: boolean;
  onSignIn: () => void;
  /**
   * Switches to the offline engine. Offered as an alternative, not a fallback: a user
   * who does not want an account still gets a working optimizer.
   */
  onUseOffline?: () => void;
};

const INTRO =
  'PromptWise uses your Google account only to verify requests. Your prompts are ' +
  'sent to the optimization service to be rewritten, and are not stored.';

/**
 * Shown when the user must sign in before optimizing. It never claims a prompt was
 * lost: the editor is not mounted while this panel is visible, so nothing is held,
 * sent, or stored.
 *
 * Each failure kind gets its own heading and body, and only the kinds that could
 * plausibly succeed on a second attempt get a repeat button. Copy is fixed, so no
 * provider exception or token can reach the screen.
 */
export function SignInPanel({
  state,
  configured,
  isWorking,
  onSignIn,
  onUseOffline,
}: SignInPanelProps) {
  const isSigningIn = state.status === 'signing-in' || isWorking;
  const failure = state.status === 'error' ? state : null;

  const heading = failure ? AUTH_ERROR_TITLES[failure.kind] : 'Sign in to start optimizing';
  const body = failure ? failure.message : INTRO;
  const showRetry = failure ? isRetryable(failure.kind) : true;
  const isBackend = failure ? isBackendFailure(failure.kind) : false;

  return (
    <section aria-labelledby="signin-heading" className="flex flex-1 flex-col justify-center gap-3">
      <div>
        <p className="text-[11px] font-medium uppercase tracking-[0.14em] text-brand">
          Prompt optimizer
        </p>
        <h1
          id="signin-heading"
          className="mt-1 text-lg font-semibold leading-snug tracking-tight"
        >
          {heading}
        </h1>
        <p
          className={`mt-1.5 text-[12px] leading-relaxed ${
            failure ? 'text-ink-muted' : 'text-ink-muted'
          }`}
        >
          {body}
        </p>
      </div>

      {!configured ? (
        <div
          role="alert"
          className="rounded-xl border border-warning/30 bg-warning-soft px-3.5 py-3"
        >
          <p className="text-[12px] font-semibold text-warning">Cloud mode is not configured</p>
          <p className="mt-1 text-[11px] leading-relaxed text-ink-muted">
            This build has no Firebase configuration, so the hosted service cannot be used.
            Offline mode works without any configuration.
          </p>
        </div>
      ) : (
        <button
          type="button"
          onClick={onSignIn}
          disabled={isSigningIn}
          aria-busy={isSigningIn || undefined}
          className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-xl bg-brand px-4 text-[13px] font-semibold text-brand-contrast shadow-sm transition-opacity hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand disabled:cursor-not-allowed disabled:opacity-50"
        >
          {isSigningIn ? (
            <>
              <span
                aria-hidden="true"
                className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-current border-t-transparent"
              />
              Opening sign-in…
            </>
          ) : failure && showRetry ? (
            isBackend ? 'Verify again' : 'Try signing in again'
          ) : (
            'Continue with Google'
          )}
        </button>
      )}

      {onUseOffline ? (
        <button
          type="button"
          onClick={onUseOffline}
          className="inline-flex h-9 w-full items-center justify-center rounded-xl border border-line bg-surface px-4 text-[12px] font-semibold text-ink transition-colors hover:border-ink-muted/50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
        >
          Use offline mode instead
        </button>
      ) : null}
    </section>
  );
}
