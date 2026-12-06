/**
 * Which engine rewrites the prompt, and the exact words used to describe it.
 *
 * There are two:
 *
 *  - `service` — the hosted HTTP service, which requires an account.
 *  - `local`   — the deterministic rule engine running in this panel. No account, no
 *                network call, no cost.
 *
 * The privacy line is the one place a user is told where their prompt goes, so it lives
 * here as data rather than being retyped in components. A copy edit can then never
 * accidentally leave the offline path claiming the prompt "is sent to the service".
 */

export type Engine = 'service' | 'local';

export type EngineCopy = {
  /** Badge beside the heading, or null when the engine is the default one. */
  badge: string | null;
  /** Must be literally true for the engine in use. */
  privacyNote: string;
};

const SERVICE_COPY: EngineCopy = {
  badge: null,
  privacyNote:
    'Your prompt is sent to the PromptWise service to be rewritten, and is not stored.',
};

const LOCAL_COPY: EngineCopy = {
  badge: 'Offline',
  privacyNote:
    'Offline mode: your prompt never leaves this device. It is rewritten by built-in rules, and token counts are estimates.',
};

export function engineCopy(engine: Engine): EngineCopy {
  return engine === 'local' ? LOCAL_COPY : SERVICE_COPY;
}

/**
 * Decide which engine actually runs, given what the user asked for.
 *
 * `preference` is null until the user chooses explicitly, so the default can differ by
 * build without the user's choice ever being overridden:
 *
 *  - an explicit "offline" always wins;
 *  - a build with no cloud configuration can never authenticate, so it runs offline
 *    rather than showing a sign-in button that cannot work;
 *  - otherwise the cloud service is the default, and a signed-out user is asked to
 *    sign in (that prompt is where "use offline instead" is offered).
 */
export function resolveEngine(preference: Engine | null, cloudConfigured: boolean): Engine {
  if (preference === 'local') return 'local';
  if (!cloudConfigured) return 'local';
  return 'service';
}
