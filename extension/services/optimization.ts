/**
 * The `OptimizationService` backed by `POST /v1/optimize`.
 *
 * Rules this file keeps:
 *  - the prompt is sent only to the configured API origin;
 *  - the bearer token is attached per request and never stored or logged;
 *  - every failure becomes a typed error with a message safe to show, and no
 *    prompt text is ever echoed into an error;
 *  - the response is validated field by field, so a malformed payload is an
 *    error rather than a half-filled result.
 *
 * `OptimizationUnavailableError` keeps its name for the UI's "unavailable" state;
 * it now means "the service could not be reached or refused the request".
 */

import { apiUrl } from '@/lib/api';
import type {
  OptimizationRequest,
  OptimizationResult,
  OptimizationService,
  TokenCountMethod,
  ValidationStatus,
} from '@/types/optimization';

export const OPTIMIZATION_UNAVAILABLE_MESSAGE =
  'The optimization service could not be reached. Check the connection to the PromptWise API and try again.';

export class OptimizationUnavailableError extends Error {
  constructor(message = OPTIMIZATION_UNAVAILABLE_MESSAGE) {
    super(message);
    this.name = 'OptimizationUnavailableError';
  }
}

/** The request was rejected: signed out, expired token, or invalid input. */
export class OptimizationRequestError extends Error {
  readonly code: string;
  readonly retryable: boolean;

  constructor(message: string, code: string, retryable = false) {
    super(message);
    this.name = 'OptimizationRequestError';
    this.code = code;
    this.retryable = retryable;
  }
}

export type HttpOptimizationServiceOptions = {
  /** Returns a bearer token, or null when the user is signed out. */
  getToken: () => Promise<string | null>;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
};

const DEFAULT_TIMEOUT_MS = 45_000;

const VALIDATION_STATUSES: readonly ValidationStatus[] = ['passed', 'warnings', 'failed'];
const TOKEN_METHODS: readonly TokenCountMethod[] = ['provider_reported', 'estimated'];

type ErrorEnvelope = {
  error?: { code?: unknown; message?: unknown };
};

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
}

function nullableNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/**
 * Validate a response body before it reaches the UI.
 *
 * A missing `optimizedPrompt` is a failure: the UI must never render a result
 * that the service did not actually return.
 */
export function parseOptimizationResult(payload: unknown): OptimizationResult {
  if (!payload || typeof payload !== 'object') {
    throw new OptimizationUnavailableError('The service returned an unreadable response.');
  }

  const body = payload as Record<string, unknown>;
  const optimizedPrompt = body.optimizedPrompt;

  if (typeof optimizedPrompt !== 'string' || optimizedPrompt.trim().length === 0) {
    throw new OptimizationUnavailableError('The service returned no optimized prompt.');
  }

  const status = VALIDATION_STATUSES.includes(body.validationStatus as ValidationStatus)
    ? (body.validationStatus as ValidationStatus)
    : 'warnings';

  const method = TOKEN_METHODS.includes(body.tokenCountMethod as TokenCountMethod)
    ? (body.tokenCountMethod as TokenCountMethod)
    : null;

  return {
    optimizedPrompt,
    originalTokenCount: nullableNumber(body.originalTokenCount),
    optimizedTokenCount: nullableNumber(body.optimizedTokenCount),
    tokensSaved: nullableNumber(body.tokensSaved),
    reductionPercent: nullableNumber(body.reductionPercent),
    tokenCountMethod: method,
    validationStatus: status,
    validationIssues: stringList(body.validationIssues),
    changeSummary: stringList(body.changeSummary),
    preservedRequirements: stringList(body.preservedRequirements),
    // Old servers do not send this field, and an absent flag is not a fallback.
    fallbackUsed: body.fallbackUsed === true,
  };
}

async function readErrorCode(response: Response): Promise<{ code: string; message: string }> {
  try {
    const body = (await response.json()) as ErrorEnvelope;
    const code = typeof body.error?.code === 'string' ? body.error.code : 'http_error';
    const message = typeof body.error?.message === 'string' ? body.error.message : '';
    return { code, message };
  } catch {
    return { code: 'http_error', message: '' };
  }
}

function failureFor(status: number, code: string): OptimizationRequestError | OptimizationUnavailableError {
  if (status === 401) {
    return new OptimizationRequestError(
      'Your session has expired. Sign in again to keep optimizing.',
      'unauthorized',
    );
  }
  if (status === 422) {
    return new OptimizationRequestError(
      'The prompt was rejected by the service. Check its length and try again.',
      code || 'validation_error',
    );
  }
  if (status === 429) {
    // All three 429s share a status, so the body code decides the message. "Out for
    // the month" must not be presented as "slow down and retry" — that advice is
    // wrong for both quota cases, and the global one cannot be fixed by this user.
    if (code === 'quota_exceeded') {
      return new OptimizationRequestError(
        'You have used your monthly allowance. It resets at the start of next month.',
        'quota_exceeded',
        false,
      );
    }
    if (code === 'global_quota_exceeded') {
      return new OptimizationRequestError(
        'PromptWise has reached its monthly capacity. Please try again next month.',
        'global_quota_exceeded',
        false,
      );
    }
    return new OptimizationRequestError(
      'You have reached the current usage limit. Try again shortly.',
      'rate_limited',
      true,
    );
  }
  return new OptimizationUnavailableError();
}

export function createHttpOptimizationService({
  getToken,
  fetchImpl,
  timeoutMs = DEFAULT_TIMEOUT_MS,
}: HttpOptimizationServiceOptions): OptimizationService {
  const doFetch = fetchImpl ?? globalThis.fetch;

  return {
    async optimize(request: OptimizationRequest): Promise<OptimizationResult> {
      if (typeof doFetch !== 'function') {
        throw new OptimizationUnavailableError(
          'This build cannot reach the optimization service.',
        );
      }

      let token: string | null;
      try {
        token = await getToken();
      } catch {
        throw new OptimizationRequestError(
          'Sign in to optimize a prompt.',
          'unauthorized',
        );
      }

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);

      let response: Response;
      try {
        response = await doFetch(apiUrl('/v1/optimize'), {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          },
          body: JSON.stringify({
            prompt: request.prompt,
            targetModel: request.targetModel,
            mode: request.mode,
          }),
          signal: controller.signal,
        });
      } catch {
        // Includes aborts and network failures. The prompt is not in this message.
        throw new OptimizationUnavailableError(
          controller.signal.aborted
            ? 'The optimization service took too long to respond. Try again.'
            : OPTIMIZATION_UNAVAILABLE_MESSAGE,
        );
      } finally {
        clearTimeout(timer);
      }

      if (!response.ok) {
        const { code } = await readErrorCode(response);
        throw failureFor(response.status, code);
      }

      let payload: unknown;
      try {
        payload = await response.json();
      } catch {
        throw new OptimizationUnavailableError('The service returned an unreadable response.');
      }

      return parseOptimizationResult(payload);
    },
  };
}
