/**
 * Backend session verification against `GET /v1/auth/me`.
 *
 * The point of this module is that a locally valid Firebase user is not "signed in"
 * until the backend accepts the token. These tests pin each failure mode separately,
 * because the UI copy differs for each one.
 */
import { describe, expect, it, vi } from 'vitest';
import { AUTH_ME_PATH, VerificationError, parseAuthMe, verifySession } from '@/services/session-verification';

const TOKEN = 'id-token-value';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

async function expectKind(run: () => Promise<unknown>, kind: string) {
  let caught: unknown;
  try {
    await run();
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(VerificationError);
  expect((caught as VerificationError).kind).toBe(kind);
}

describe('parseAuthMe', () => {
  it('accepts the documented payload', () => {
    expect(parseAuthMe({ authenticated: true, uid: 'u1' })).toEqual({
      authenticated: true,
      uid: 'u1',
    });
  });

  it('rejects a payload that is not authenticated', () => {
    expect(() => parseAuthMe({ authenticated: false, uid: 'u1' })).toThrow(VerificationError);
  });

  it('rejects a missing or blank uid', () => {
    expect(() => parseAuthMe({ authenticated: true })).toThrow(VerificationError);
    expect(() => parseAuthMe({ authenticated: true, uid: '   ' })).toThrow(VerificationError);
  });

  it('rejects non-object payloads', () => {
    for (const value of [null, 'ok', 42, []]) {
      expect(() => parseAuthMe(value)).toThrow(VerificationError);
    }
  });
});

describe('verifySession', () => {
  it('attaches the Firebase ID token as a bearer token', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ authenticated: true, uid: 'u1' }));

    const result = await verifySession({ getIdToken: async () => TOKEN, fetchImpl });

    expect(result).toEqual({ authenticated: true, uid: 'u1' });
    expect(fetchImpl).toHaveBeenCalledOnce();

    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toContain(AUTH_ME_PATH);
    expect(url.startsWith('https://') || url.startsWith('http://127.0.0.1')).toBe(true);
    expect((init.headers as Record<string, string>).Authorization).toBe(`Bearer ${TOKEN}`);
    expect(init.method).toBe('GET');
  });

  it('reports no_token when signed out', async () => {
    const fetchImpl = vi.fn();
    await expectKind(
      () => verifySession({ getIdToken: async () => null, fetchImpl }),
      'no_token',
    );
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('reports no_token when the token cannot be read', async () => {
    const fetchImpl = vi.fn();
    await expectKind(
      () =>
        verifySession({
          getIdToken: async () => {
            throw new Error('refresh failed');
          },
          fetchImpl,
        }),
      'no_token',
    );
  });

  it('reports unauthorized on 401 without echoing the token', async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({ error: { code: 'unauthorized' } }, 401),
    );

    try {
      await verifySession({ getIdToken: async () => TOKEN, fetchImpl });
      throw new Error('expected a failure');
    } catch (error) {
      expect((error as VerificationError).kind).toBe('unauthorized');
      expect((error as Error).message).not.toContain(TOKEN);
    }
  });

  it('reports unreachable on a network failure', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    });
    await expectKind(
      () => verifySession({ getIdToken: async () => TOKEN, fetchImpl }),
      'unreachable',
    );
  });

  it('reports unreachable on a server error such as 503', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ error: {} }, 503));
    await expectKind(
      () => verifySession({ getIdToken: async () => TOKEN, fetchImpl }),
      'unreachable',
    );
  });

  it('reports unexpected_response on an unreadable body', async () => {
    const fetchImpl = vi.fn(async () => new Response('not json', { status: 200 }));
    await expectKind(
      () => verifySession({ getIdToken: async () => TOKEN, fetchImpl }),
      'unexpected_response',
    );
  });

  it('reports unexpected_response on a malformed payload', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ authenticated: 'yes' }));
    await expectKind(
      () => verifySession({ getIdToken: async () => TOKEN, fetchImpl }),
      'unexpected_response',
    );
  });

  it('asks for a fresh token on every call, so a refresh is picked up', async () => {
    const getIdToken = vi.fn(async () => TOKEN);
    const fetchImpl = vi.fn(async () => jsonResponse({ authenticated: true, uid: 'u1' }));

    await verifySession({ getIdToken, fetchImpl });
    await verifySession({ getIdToken, fetchImpl });

    expect(getIdToken).toHaveBeenCalledTimes(2);
  });
});
