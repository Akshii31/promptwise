import { describe, expect, it, vi } from 'vitest';
import {
  OptimizationRequestError,
  OptimizationUnavailableError,
  createHttpOptimizationService,
  parseOptimizationResult,
} from '@/services/optimization';

const REQUEST = { prompt: 'Make this shorter.', targetModel: 'chatgpt', mode: 'concise' } as const;

const VALID_BODY = {
  optimizedPrompt: 'Shorten this.',
  originalTokenCount: 24,
  optimizedTokenCount: 18,
  tokensSaved: 6,
  reductionPercent: 25,
  tokenCountMethod: 'provider_reported',
  validationStatus: 'passed',
  validationIssues: [],
  changeSummary: ['Removed filler.'],
  preservedRequirements: ['Keeps meaning.'],
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function serviceWith(response: Response | (() => Promise<Response>), token: string | null = 'tok') {
  const fetchImpl = vi.fn(
    typeof response === 'function' ? response : async () => response,
  ) as unknown as typeof fetch;
  return {
    fetchImpl,
    service: createHttpOptimizationService({
      getToken: async () => token,
      fetchImpl,
    }),
  };
}

describe('createHttpOptimizationService', () => {
  it('posts to /v1/optimize with the bearer token and the request body', async () => {
    const { fetchImpl, service } = await (async () =>
      serviceWith(jsonResponse(VALID_BODY)))();

    await service.optimize({ ...REQUEST });

    const [url, init] = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls[0] as [
      string,
      RequestInit,
    ];
    expect(url).toMatch(/\/v1\/optimize$/);
    expect(init.method).toBe('POST');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer tok');
    expect(JSON.parse(String(init.body))).toEqual({
      prompt: 'Make this shorter.',
      targetModel: 'chatgpt',
      mode: 'concise',
    });
  });

  it('omits Authorization when signed out rather than sending "Bearer null"', async () => {
    const { fetchImpl, service } = await (async () =>
      serviceWith(jsonResponse(VALID_BODY), null))();

    await service.optimize({ ...REQUEST });

    const [, init] = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls[0] as [
      string,
      RequestInit,
    ];
    expect((init.headers as Record<string, string>).Authorization).toBeUndefined();
  });

  it('returns a validated result', async () => {
    const { service } = serviceWith(jsonResponse(VALID_BODY));

    const result = await service.optimize({ ...REQUEST });

    // The parsed result carries the full typed contract, including the flag the server
    // may omit; `VALID_BODY` describes the wire payload, so the flag is added here.
    expect(result).toEqual({ ...VALID_BODY, fallbackUsed: false });
  });

  it('treats honest nulls as nulls, not zeros', async () => {
    const { service } = serviceWith(
      jsonResponse({
        ...VALID_BODY,
        originalTokenCount: null,
        optimizedTokenCount: null,
        tokensSaved: null,
        reductionPercent: null,
        tokenCountMethod: null,
      }),
    );

    const result = await service.optimize({ ...REQUEST });

    expect(result.originalTokenCount).toBeNull();
    expect(result.tokensSaved).toBeNull();
    expect(result.tokenCountMethod).toBeNull();
  });

  it('maps 401 to a sign-in request that is not retryable inline', async () => {
    const { service } = serviceWith(
      jsonResponse({ error: { code: 'unauthorized', message: 'nope' } }, 401),
    );

    const error = await service.optimize({ ...REQUEST }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(OptimizationRequestError);
    expect((error as OptimizationRequestError).code).toBe('unauthorized');
    expect((error as OptimizationRequestError).retryable).toBe(false);
  });

  it('marks 429 as retryable', async () => {
    const { service } = serviceWith(
      jsonResponse({ error: { code: 'rate_limited' } }, 429),
    );

    const error = (await service.optimize({ ...REQUEST }).catch((e: unknown) => e)) as
      OptimizationRequestError;

    expect(error.retryable).toBe(true);
  });

  // All three limits answer 429, so the body code is the only thing that can tell
  // them apart. Treating "out for the month" as "retry in a moment" is wrong advice,
  // and the service-wide cap is not something the user can fix at all.
  it('reports monthly allowance exhaustion as final, not retryable', async () => {
    const { service } = serviceWith(
      jsonResponse({ error: { code: 'quota_exceeded' } }, 429),
    );

    const error = (await service.optimize({ ...REQUEST }).catch((e: unknown) => e)) as
      OptimizationRequestError;

    expect(error.code).toBe('quota_exceeded');
    expect(error.retryable).toBe(false);
    expect(error.message).toContain('monthly allowance');
    expect(error.message).not.toContain('Try again shortly');
  });

  it('reports the service-wide cap separately from the user allowance', async () => {
    const { service } = serviceWith(
      jsonResponse({ error: { code: 'global_quota_exceeded' } }, 429),
    );

    const error = (await service.optimize({ ...REQUEST }).catch((e: unknown) => e)) as
      OptimizationRequestError;

    expect(error.code).toBe('global_quota_exceeded');
    expect(error.retryable).toBe(false);
    expect(error.message).toContain('capacity');
    // It must not read as the user's own allowance being used up.
    expect(error.message).not.toContain('monthly allowance');
  });

  it('keeps an unknown 429 as the retryable rate limit', async () => {
    const { service } = serviceWith(jsonResponse({ error: {} }, 429));

    const error = (await service.optimize({ ...REQUEST }).catch((e: unknown) => e)) as
      OptimizationRequestError;

    expect(error.code).toBe('rate_limited');
    expect(error.retryable).toBe(true);
    expect(error.message).toContain('Try again shortly');
  });

  it('does not put the three limit messages into the same sentence', async () => {
    const messages = await Promise.all(
      ['quota_exceeded', 'global_quota_exceeded', 'rate_limited'].map(async (code) => {
        const { service } = serviceWith(jsonResponse({ error: { code } }, 429));
        const error = (await service.optimize({ ...REQUEST }).catch((e: unknown) => e)) as
          OptimizationRequestError;
        return error.message;
      }),
    );

    expect(new Set(messages).size).toBe(3);
  });

  it('maps a server error to unavailable', async () => {
    const { service } = serviceWith(
      jsonResponse({ error: { code: 'service_unavailable' } }, 503),
    );

    await expect(service.optimize({ ...REQUEST })).rejects.toBeInstanceOf(
      OptimizationUnavailableError,
    );
  });

  it('never puts the prompt into an error message', async () => {
    const prompt = 'SECRET-PROMPT-MARKER-99';
    const { service } = serviceWith(jsonResponse({ error: { message: 'boom' } }, 500));

    const error = (await service
      .optimize({ ...REQUEST, prompt })
      .catch((e: unknown) => e)) as Error;

    expect(error.message).not.toContain(prompt);
  });

  it('reports a timeout as unavailable', async () => {
    const fetchImpl = (async () => {
      throw new DOMException('aborted', 'AbortError');
    }) as unknown as typeof fetch;
    const service = createHttpOptimizationService({
      getToken: async () => 'tok',
      fetchImpl,
      timeoutMs: 5,
    });

    await expect(service.optimize({ ...REQUEST })).rejects.toBeInstanceOf(
      OptimizationUnavailableError,
    );
  });

  it('reports a network failure as unavailable', async () => {
    const fetchImpl = (async () => {
      throw new TypeError('Failed to fetch');
    }) as unknown as typeof fetch;
    const service = createHttpOptimizationService({ getToken: async () => 'tok', fetchImpl });

    await expect(service.optimize({ ...REQUEST })).rejects.toBeInstanceOf(
      OptimizationUnavailableError,
    );
  });

  it('rejects a token failure as a request error', async () => {
    const service = createHttpOptimizationService({
      getToken: async () => {
        throw new Error('no token');
      },
      fetchImpl: vi.fn() as unknown as typeof fetch,
    });

    await expect(service.optimize({ ...REQUEST })).rejects.toBeInstanceOf(
      OptimizationRequestError,
    );
  });
});

describe('parseOptimizationResult', () => {
  it('rejects a missing prompt instead of rendering an empty result', () => {
    expect(() => parseOptimizationResult({ ...VALID_BODY, optimizedPrompt: '   ' })).toThrow(
      OptimizationUnavailableError,
    );
  });

  it('rejects a non-object payload', () => {
    expect(() => parseOptimizationResult(null)).toThrow(OptimizationUnavailableError);
    expect(() => parseOptimizationResult('text')).toThrow(OptimizationUnavailableError);
  });

  it('drops non-string list entries', () => {
    const result = parseOptimizationResult({
      ...VALID_BODY,
      changeSummary: ['ok', 42, null, '', '  '],
    });

    expect(result.changeSummary).toEqual(['ok']);
  });

  it('falls back to "warnings" for an unexpected validation status', () => {
    const result = parseOptimizationResult({ ...VALID_BODY, validationStatus: 'banana' });

    expect(result.validationStatus).toBe('warnings');
  });

  // The backend began sending this flag after the extension shipped, so its absence
  // must mean "normal result", never a fallback.
  it('defaults the fallback flag to false when the server omits it', () => {
    const result = parseOptimizationResult({ ...VALID_BODY });

    expect(result.fallbackUsed).toBe(false);
  });

  it('keeps the fallback flag when the server sets it', () => {
    const result = parseOptimizationResult({ ...VALID_BODY, fallbackUsed: true });

    expect(result.fallbackUsed).toBe(true);
  });

  it('does not treat a truthy non-boolean fallback value as a fallback', () => {
    const result = parseOptimizationResult({ ...VALID_BODY, fallbackUsed: 'yes' });

    expect(result.fallbackUsed).toBe(false);
  });

  it('keeps a zero token saving rather than treating it as missing', () => {
    const result = parseOptimizationResult({
      ...VALID_BODY,
      originalTokenCount: null,
      optimizedTokenCount: null,
      tokensSaved: 0,
      reductionPercent: 0,
      tokenCountMethod: null,
      fallbackUsed: true,
    });

    expect(result.tokensSaved).toBe(0);
    expect(result.reductionPercent).toBe(0);
    expect(result.originalTokenCount).toBeNull();
  });
});
