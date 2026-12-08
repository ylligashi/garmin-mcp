import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import {
  chunkRange,
  DAILY_SUMMARIES_PATH,
  mapDailySummary,
  parseTokenResponse,
  PersonalApiProvider,
  TOKEN_PATH,
} from '../../src/garmin/personal-api.js';
import { dailySummarySchema, METRICS } from '../../src/garmin/types.js';
import { AppError } from '../../src/utils/errors.js';
import { FIXED_NOW, makeService } from '../helpers.js';

const fixture: unknown = JSON.parse(
  readFileSync(new URL('../fixtures/personal-api/daily-summaries-v2.json', import.meta.url), 'utf8'),
);

const FAKE_KEY = 'synthetic-test-key';
const NOW = FIXED_NOW.getTime();

function b64url(value: object): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

/** Unsigned, synthetic JWT; only its `exp` claim is read. */
function fakeJwt(expSeconds: number, id = 'a'): string {
  return `${b64url({ alg: 'none', typ: 'JWT' })}.${b64url({ exp: expSeconds, jti: id })}.sig`;
}

interface Call {
  method: string;
  url: URL;
  authorization: string | null;
}

type Handler = (call: Call) => Response | Promise<Response>;

function provider(handler: Handler, now: () => number = () => NOW) {
  const calls: Call[] = [];
  const fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const headers = new Headers(init?.headers);
    const call = { method: init?.method ?? 'GET', url, authorization: headers.get('authorization') };
    calls.push(call);
    return handler(call);
  }) as unknown as typeof fetch;
  const p = new PersonalApiProvider({
    apiKey: FAKE_KEY,
    http: { fetch: fetchImpl, sleep: async () => undefined, random: () => 0, maxRetries: 1 },
    now,
  });
  return { p, calls };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const range = { startDate: '2026-11-29', endDate: '2026-12-01' };

function standardHandler(token = fakeJwt(NOW / 1000 + 86_400)): Handler {
  return (call) => {
    if (call.url.pathname === TOKEN_PATH) return new Response(token, { status: 200 });
    if (call.url.pathname === DAILY_SUMMARIES_PATH) return json(fixture);
    return new Response(null, { status: 404 });
  };
}

describe('parseTokenResponse', () => {
  it('reads expiry from the exp claim', () => {
    const t = parseTokenResponse(`  ${fakeJwt(2_000_000_000)}\n`, NOW);
    expect(t.expiresAt).toBe(2_000_000_000_000);
    expect(t.value).not.toMatch(/\s/);
  });

  it('accepts a JSON-encoded string body', () => {
    const jwt = fakeJwt(2_000_000_000);
    expect(parseTokenResponse(JSON.stringify(jwt), NOW).value).toBe(jwt);
  });

  it('falls back to a conservative lifetime without exp', () => {
    const t = parseTokenResponse(`${b64url({ alg: 'none' })}.${b64url({})}.x`, NOW);
    expect(t.expiresAt).toBeGreaterThan(NOW);
    expect(t.expiresAt).toBeLessThanOrEqual(NOW + 24 * 3600_000);
  });

  it('rejects bodies that are not a JWT without echoing them', () => {
    try {
      parseTokenResponse('<html>error page with secret</html>', NOW);
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(AppError);
      expect((e as AppError).code).toBe('UPSTREAM_INVALID_RESPONSE');
      expect((e as AppError).message).not.toContain('secret');
    }
  });
});

describe('chunkRange', () => {
  it('splits long ranges into upstream-sized chunks', () => {
    expect(chunkRange({ startDate: '2026-01-01', endDate: '2026-01-05' }, 2)).toEqual([
      { startDate: '2026-01-01', endDate: '2026-01-02' },
      { startDate: '2026-01-03', endDate: '2026-01-04' },
      { startDate: '2026-01-05', endDate: '2026-01-05' },
    ]);
    expect(chunkRange({ startDate: '2025-01-01', endDate: '2026-01-01' }, 365)).toHaveLength(2);
  });
});

describe('mapDailySummary', () => {
  it('maps every documented field and validates against the domain schema', () => {
    const doc = fixture as { data: Parameters<typeof mapDailySummary>[0][] };
    const s = mapDailySummary(doc.data[0]!);
    expect(dailySummarySchema.parse(s)).toEqual({
      date: '2026-11-29',
      steps: 10234,
      distanceMeters: 7811.5,
      activeCalories: 612,
      totalCalories: 2312,
      restingHeartRateBpm: 52,
      minHeartRateBpm: 47,
      maxHeartRateBpm: 158,
      averageStressLevel: 31,
      bodyBatteryHighest: 86,
      bodyBatteryLowest: 18,
      sleepDurationSeconds: null,
      intensityMinutes: 35,
    });
  });

  it('turns missing values and negative sentinels into null, never zero', () => {
    const s = mapDailySummary({
      calendarDate: '2026-11-30',
      movement: { steps: { value: 312 } },
      stress: { avgLevel: -1 },
      bodyBattery: { minValue: -2, maxValue: -2 },
    });
    expect(s.steps).toBe(312);
    expect(s.distanceMeters).toBeNull();
    expect(s.averageStressLevel).toBeNull();
    expect(s.bodyBatteryHighest).toBeNull();
    expect(s.intensityMinutes).toBeNull();
    expect(s.restingHeartRateBpm).toBeNull();
  });
});

describe('PersonalApiProvider', () => {
  it('exchanges the key once, then calls the API with the bearer token', async () => {
    const token = fakeJwt(NOW / 1000 + 86_400);
    const { p, calls } = provider(standardHandler(token));
    const days = await p.getDailySummaries({ range, timeZone: 'Europe/Oslo' });

    expect(days.map((d) => d.date)).toEqual(['2026-11-29', '2026-11-30']); // empty day omitted
    expect(calls[0]).toMatchObject({ method: 'POST', authorization: `ApiKey ${FAKE_KEY}` });
    expect(calls[0]!.url.href).toBe(`https://personal.connectapi.garmin.com${TOKEN_PATH}`);
    expect(calls[1]).toMatchObject({ method: 'GET', authorization: `Bearer ${token}` });
    expect(calls[1]!.url.searchParams.get('startDate')).toBe('2026-11-29');
    expect(calls[1]!.url.searchParams.get('endDate')).toBe('2026-12-01');

    await p.getDailySummaries({ range, timeZone: 'Europe/Oslo' });
    expect(calls.filter((c) => c.url.pathname === TOKEN_PATH)).toHaveLength(1);
  });

  it('re-exchanges the key when the token is close to expiry', async () => {
    let now = NOW;
    const { p, calls } = provider(standardHandler(fakeJwt(NOW / 1000 + 2 * 3600)), () => now);
    await p.getDailySummaries({ range, timeZone: 'UTC' });
    now += 90 * 60_000; // 30 minutes left, inside the renewal window
    await p.getDailySummaries({ range, timeZone: 'UTC' });
    expect(calls.filter((c) => c.url.pathname === TOKEN_PATH)).toHaveLength(2);
  });

  it('re-exchanges once on 401 and retries the data request', async () => {
    let tokens = 0;
    let dataCalls = 0;
    const { p, calls } = provider((call) => {
      if (call.url.pathname === TOKEN_PATH) return new Response(fakeJwt(NOW / 1000 + 86_400, `t${++tokens}`));
      dataCalls++;
      return dataCalls === 1 ? new Response(null, { status: 401 }) : json(fixture);
    });
    const days = await p.getDailySummaries({ range, timeZone: 'UTC' });
    expect(days).toHaveLength(2);
    expect(tokens).toBe(2);
    expect(calls.at(-1)!.authorization).not.toBe(calls[1]!.authorization);
  });

  it('reports a rejected key as UPSTREAM_AUTH', async () => {
    const { p } = provider(() => new Response(null, { status: 401 }));
    await expect(p.getDailySummaries({ range, timeZone: 'UTC' })).rejects.toMatchObject({ code: 'UPSTREAM_AUTH' });
  });

  it('rejects an unexpected payload shape', async () => {
    const { p } = provider((call) =>
      call.url.pathname === TOKEN_PATH ? new Response(fakeJwt(NOW / 1000 + 86_400)) : json({ data: 'nope' }),
    );
    await expect(p.getDailySummaries({ range, timeZone: 'UTC' })).rejects.toMatchObject({
      code: 'UPSTREAM_INVALID_RESPONSE',
    });
  });

  it('chunks ranges longer than one year', async () => {
    const { p, calls } = provider((call) =>
      call.url.pathname === TOKEN_PATH ? new Response(fakeJwt(NOW / 1000 + 86_400)) : json({ data: [] }),
    );
    await p.getDailySummaries({ range: { startDate: '2025-11-01', endDate: '2026-12-01' }, timeZone: 'UTC' });
    const data = calls.filter((c) => c.url.pathname === DAILY_SUMMARIES_PATH);
    expect(data).toHaveLength(2);
    expect(data[0]!.url.searchParams.get('endDate')).toBe('2026-10-31');
    expect(data[1]!.url.searchParams.get('startDate')).toBe('2026-11-01');
  });

  it('advertises every metric and reports real data', () => {
    const { p } = provider(standardHandler());
    expect([...p.capabilities].toSorted()).toEqual([...METRICS].toSorted());
    expect(p.synthetic).toBe(false);
  });

  it('serves get_daily_summary through the health service', async () => {
    const { p } = provider(standardHandler());
    const service = makeService(p);
    const result = await service.getDailySummary('2026-11-29');
    expect(result.data?.steps).toBe(10234);
    expect(result.source).toBe('garmin');
    expect(result.warnings.some((w) => w.includes('get_sleep'))).toBe(true);
  });
});
