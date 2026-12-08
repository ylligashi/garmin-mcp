import { describe, expect, it, vi } from 'vitest';
import { HttpClient, parseRetryAfter, RefreshingToken } from '../../src/garmin/client.js';
import { AppError } from '../../src/utils/errors.js';

type Handler = (url: URL, init: RequestInit) => Promise<Response> | Response;

function client(handler: Handler, extra: Partial<ConstructorParameters<typeof HttpClient>[0]> = {}) {
  const calls: URL[] = [];
  const sleeps: number[] = [];
  const fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    calls.push(url);
    return handler(url, init ?? {});
  }) as unknown as typeof fetch;
  const c = new HttpClient({
    baseUrl: 'https://api.example.test',
    fetch: fetchImpl,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    random: () => 0.5,
    ...extra,
  });
  return { c, calls, sleeps };
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

async function codeOf(p: Promise<unknown>): Promise<string> {
  try {
    await p;
    return 'resolved';
  } catch (e) {
    return e instanceof AppError ? e.code : 'other';
  }
}

describe('HttpClient', () => {
  it('returns parsed JSON and builds query strings', async () => {
    const { c, calls } = client(() => json({ ok: true }));
    await expect(c.getJson('/v1/x', { date: '2026-12-01', skip: undefined })).resolves.toEqual({ ok: true });
    expect(calls[0]?.href).toBe('https://api.example.test/v1/x?date=2026-12-01');
  });

  it('refuses non-allowlisted hosts (SSRF guard)', async () => {
    const { c, calls } = client(() => json({}));
    expect(await codeOf(c.getJson('https://evil.example.test/steal'))).toBe('INTERNAL');
    expect(await codeOf(c.getJson('//evil.example.test/steal'))).toBe('INTERNAL');
    expect(calls).toHaveLength(0);
  });

  it('requires an https base URL', () => {
    expect(() => new HttpClient({ baseUrl: 'http://api.example.test' })).toThrow(AppError);
  });

  it('retries 5xx with bounded exponential backoff and jitter', async () => {
    let n = 0;
    const { c, sleeps } = client(() => (++n < 3 ? new Response('boom', { status: 503 }) : json({ ok: 1 })));
    await expect(c.getJson('/x')).resolves.toEqual({ ok: 1 });
    expect(sleeps).toEqual([250, 500]); // random 0.5 * 500*2^attempt
  });

  it('gives up after maxRetries on persistent 5xx', async () => {
    const { c, calls } = client(() => new Response('', { status: 500 }), { maxRetries: 2 });
    expect(await codeOf(c.getJson('/x'))).toBe('UPSTREAM_UNAVAILABLE');
    expect(calls).toHaveLength(3);
  });

  it('respects Retry-After on 429', async () => {
    let n = 0;
    const { c, sleeps } = client(() =>
      ++n === 1 ? new Response('', { status: 429, headers: { 'retry-after': '2' } }) : json({}),
    );
    await c.getJson('/x');
    expect(sleeps).toEqual([2000]);
  });

  it('surfaces rate limits with retryAfterSeconds when Retry-After is too long', async () => {
    const { c, calls } = client(() => new Response('', { status: 429, headers: { 'retry-after': '3600' } }));
    const err = await c.getJson('/x').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AppError);
    expect((err as AppError).code).toBe('UPSTREAM_RATE_LIMITED');
    expect((err as AppError).retryAfterSeconds).toBe(3600);
    expect((err as AppError).retryable).toBe(true);
    expect(calls).toHaveLength(1);
  });

  it('does not retry invalid credentials and refreshes at most once', async () => {
    const onUnauthorized = vi.fn(async () => undefined);
    const { c, calls } = client(() => new Response('', { status: 401 }), { onUnauthorized });
    expect(await codeOf(c.getJson('/x'))).toBe('UPSTREAM_AUTH');
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
    expect(calls).toHaveLength(2);
  });

  it('recovers after a credential refresh', async () => {
    let token = 'old';
    const { c } = client(
      (_u, init) =>
        (init.headers as Record<string, string>).authorization === 'Bearer new'
          ? json({ ok: 1 })
          : new Response('', { status: 401 }),
      {
        getAuthorization: async () => `Bearer ${token}`,
        onUnauthorized: async () => {
          token = 'new';
        },
      },
    );
    await expect(c.getJson('/x')).resolves.toEqual({ ok: 1 });
  });

  it('maps 404, other 4xx and malformed JSON', async () => {
    expect(await codeOf(client(() => new Response('', { status: 404 })).c.getJson('/x'))).toBe('NOT_FOUND');
    expect(await codeOf(client(() => new Response('', { status: 400 })).c.getJson('/x'))).toBe(
      'UPSTREAM_INVALID_RESPONSE',
    );
    expect(await codeOf(client(() => new Response('{not json', { status: 200 })).c.getJson('/x'))).toBe(
      'UPSTREAM_INVALID_RESPONSE',
    );
  });

  it('times out slow requests and retries them', async () => {
    const { c, calls } = client(
      (_u, init) =>
        new Promise((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'TimeoutError')));
        }),
      { timeoutMs: 10, maxRetries: 1 },
    );
    expect(await codeOf(c.getJson('/x'))).toBe('UPSTREAM_TIMEOUT');
    expect(calls).toHaveLength(2);
  });

  it('never includes response bodies in error messages', async () => {
    const { c } = client(() => new Response('{"email":"person@example.test"}', { status: 400 }));
    const err = (await c.getJson('/x').catch((e: unknown) => e)) as AppError;
    expect(err.message).not.toContain('person@example.test');
  });
});

describe('parseRetryAfter', () => {
  it('parses seconds and HTTP dates', () => {
    expect(parseRetryAfter('5')).toBe(5000);
    expect(parseRetryAfter('Tue, 01 Dec 2026 12:00:10 GMT', Date.parse('2026-12-01T12:00:00Z'))).toBe(10_000);
    expect(parseRetryAfter('garbage')).toBeUndefined();
    expect(parseRetryAfter(null)).toBeUndefined();
  });
});

describe('RefreshingToken', () => {
  it('coalesces concurrent refreshes', async () => {
    const t = 0;
    const refresh = vi.fn(async () => ({ value: `tok${refresh.mock.calls.length}`, expiresAt: t + 3_600_000 }));
    const token = new RefreshingToken(refresh, 60_000, () => t);
    const values = await Promise.all([token.get(), token.get(), token.get()]);
    expect(new Set(values).size).toBe(1);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('refreshes before expiry and after invalidation', async () => {
    let t = 0;
    const refresh = vi.fn(async () => ({ value: `tok${refresh.mock.calls.length}`, expiresAt: t + 120_000 }));
    const token = new RefreshingToken(refresh, 60_000, () => t);
    expect(await token.get()).toBe('tok1');
    t = 59_000;
    expect(await token.get()).toBe('tok1');
    t = 61_000;
    expect(await token.get()).toBe('tok2');
    token.invalidate();
    expect(await token.get()).toBe('tok3');
  });

  it('does not cache refresh failures', async () => {
    const refresh = vi
      .fn<() => Promise<{ value: string; expiresAt: number }>>()
      .mockRejectedValueOnce(new Error('down'))
      .mockResolvedValueOnce({ value: 'ok', expiresAt: Date.now() + 3_600_000 });
    const token = new RefreshingToken(refresh);
    await expect(token.get()).rejects.toThrow('down');
    await expect(token.get()).resolves.toBe('ok');
  });
});
