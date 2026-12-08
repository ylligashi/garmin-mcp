import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { FITNESS_AGE_PATH, PersonalApiProvider, TOKEN_PATH, VO2_MAX_PATH } from '../../src/garmin/personal-api.js';
import { fitnessAgeSchema, vo2MaxDaySchema } from '../../src/garmin/types.js';
import { AppError } from '../../src/utils/errors.js';
import { FIXED_NOW, makeService } from '../helpers.js';

const NOW = FIXED_NOW.getTime();

function fixture(name: string): unknown {
  return JSON.parse(readFileSync(new URL(`../fixtures/personal-api/${name}.json`, import.meta.url), 'utf8'));
}

const b64url = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
const TOKEN = `${b64url({ alg: 'none' })}.${b64url({ exp: NOW / 1000 + 86_400 })}.sig`;
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function provider(route: (url: URL) => Response) {
  const urls: URL[] = [];
  const fetchImpl = vi.fn((input: string | URL | Request) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.pathname === TOKEN_PATH) return Promise.resolve(new Response(TOKEN));
    urls.push(url);
    return Promise.resolve(route(url));
  }) as unknown as typeof fetch;
  const p = new PersonalApiProvider({
    apiKey: 'synthetic-test-key',
    http: { fetch: fetchImpl, sleep: async () => undefined, random: () => 0, maxRetries: 0 },
    now: () => NOW,
  });
  return { p, urls };
}

describe('Personal API fitness age', () => {
  it('maps the most recently updated entry with components sorted by priority', async () => {
    const { p, urls } = provider(() => json(fixture('fitness-age')));
    const fa = await p.getFitnessAge('2026-12-01');
    expect(urls[0]!.pathname).toBe(`${FITNESS_AGE_PATH}/2026-12-01`);
    expect(fitnessAgeSchema.parse(fa)).toEqual(fa);
    expect(fa).toMatchObject({
      date: '2026-12-01',
      fitnessAge: 36.4,
      chronologicalAge: 40,
      achievableFitnessAge: 33.9,
      previousFitnessAge: 36.9,
      lastUpdated: '2026-11-30T05:12:00.000Z',
      invalidReason: null,
    });
    expect(fa!.components.map((c) => c.key)).toEqual(['vigorousDaysAvg', 'rhr', 'bmi']);
    expect(fa!.components[1]).toMatchObject({ key: 'rhr', value: 55, targetValue: null, potentialAge: null });
    expect(fa!.components[2]).toMatchObject({ key: 'bmi', stale: true, lastMeasurementDate: '2026-10-02' });
  });

  it('returns null for an empty array or body, and reports an invalid reason', async () => {
    expect(await provider(() => json([])).p.getFitnessAge('2026-12-01')).toBeNull();
    expect(await provider(() => new Response(null, { status: 204 })).p.getFitnessAge('2026-12-01')).toBeNull();
    const invalid = await provider(() => json([{ invalidReason: 'USER_EMPTY_AGE' }])).p.getFitnessAge('2026-12-01');
    expect(invalid).toMatchObject({ fitnessAge: null, invalidReason: 'USER_EMPTY_AGE', components: [] });
  });

  it('accepts a single object, as Garmin Connect returns for this path', async () => {
    const entries = fixture('fitness-age') as object[];
    const latest = await provider(() => json(fixture('fitness-age'))).p.getFitnessAge('2026-12-01');
    const single = entries.find((e) => (e as { fitnessAge?: number }).fitnessAge === latest!.fitnessAge);
    const fa = await provider(() => json(single)).p.getFitnessAge('2026-12-01');
    expect(fa).toEqual(latest);
  });

  it('rejects a body that is neither an object nor an array', async () => {
    await expect(provider(() => json('oops')).p.getFitnessAge('2026-12-01')).rejects.toMatchObject({
      code: 'UPSTREAM_INVALID_RESPONSE',
    });
  });

  it('adds the change since the previous value and versus actual age in the service', async () => {
    const { p } = provider(() => json(fixture('fitness-age')));
    const result = await makeService(p).getFitnessAge('2026-12-01');
    expect(result.source).toBe('garmin');
    expect(result.data?.derived).toMatchObject({ changeSincePrevious: -0.5, yearsVersusActualAge: -3.6 });
    expect(result.warnings.some((w) => w.includes('bmi'))).toBe(true);
  });

  it('explains a missing fitness age in the service', async () => {
    const { p } = provider(() => json([{ invalidReason: 'USER_EMPTY_AGE' }]));
    const result = await makeService(p).getFitnessAge('2026-12-01');
    expect(result.data).toBeNull();
    expect(result.missingMetrics).toEqual(['fitnessAge']);
    expect(result.warnings[0]).toContain('USER_EMPTY_AGE');
  });
});

describe('Personal API VO2 max', () => {
  it('maps precise values, skips empty days and sorts by date', async () => {
    const { p, urls } = provider(() => json(fixture('vo2-max')));
    const days = await p.getVo2Max({ range: { startDate: '2026-11-29', endDate: '2026-12-01' }, timeZone: 'UTC' });
    expect(urls[0]!.pathname).toBe(`${VO2_MAX_PATH}/2026-11-29/2026-12-01`);
    for (const d of days) expect(vo2MaxDaySchema.parse(d)).toEqual(d);
    expect(days).toEqual([
      { date: '2026-11-29', generic: 47.6, cycling: null },
      { date: '2026-12-01', generic: 48, cycling: 44.2 },
    ]);
  });

  it('splits long ranges into 28-day requests', async () => {
    const { p, urls } = provider(() => json([]));
    await p.getVo2Max({ range: { startDate: '2026-10-01', endDate: '2026-12-01' }, timeZone: 'UTC' });
    expect(urls).toHaveLength(3);
  });

  it('defaults to 30 days in the service, reports the latest value and is not partial', async () => {
    const { p, urls } = provider(() => json(fixture('vo2-max')));
    const result = await makeService(p).getVo2Max();
    expect(result.period).toEqual({ startDate: '2026-11-02', endDate: '2026-12-01' });
    expect(urls).toHaveLength(2);
    expect(result.data.latest).toEqual({ date: '2026-12-01', generic: 48, cycling: 44.2 });
    expect(result.data.statistics.values.generic).toMatchObject({ count: 2, mean: 47.8 });
    expect(result.partial).toBe(false);
    expect(result.warnings).toEqual([]);
  });

  it('rejects an explicit range that is too long', async () => {
    const { p } = provider(() => json([]));
    await expect(makeService(p, { maxRangeDays: 10 }).getVo2Max('2026-11-01', '2026-12-01')).rejects.toBeInstanceOf(
      AppError,
    );
  });
});

describe('synthetic provider', () => {
  it('serves fitness age and VO2 max', async () => {
    const service = makeService();
    const fa = await service.getFitnessAge();
    expect(fa.synthetic).toBe(true);
    expect(fa.data?.fitnessAge).not.toBeNull();
    const vo2 = await service.getVo2Max();
    expect(vo2.data.days.length).toBeGreaterThan(0);
  });
});
