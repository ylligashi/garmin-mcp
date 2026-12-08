import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import {
  ACTIVITIES_PATH,
  ACTIVITY_PATH,
  BODY_BATTERY_PATH,
  HEART_RATE_PATH,
  HRV_PATH,
  PersonalApiProvider,
  SLEEP_PATH,
  STEPS_PATH,
  STRESS_PATH,
  TOKEN_PATH,
  WEIGHT_PATH,
} from '../../src/garmin/personal-api.js';
import { readings, toIsoInstant } from '../../src/garmin/personal-api-mapping.js';
import {
  activityDetailsSchema,
  activitySchema,
  bodyBatterySchema,
  heartRateDaySchema,
  hrvNightSchema,
  sleepSchema,
  stepsDaySchema,
  stressDaySchema,
  weightMeasurementSchema,
} from '../../src/garmin/types.js';
import { FIXED_NOW, makeService } from '../helpers.js';

const NOW = FIXED_NOW.getTime();

function fixture(name: string): unknown {
  return JSON.parse(readFileSync(new URL(`../fixtures/personal-api/${name}.json`, import.meta.url), 'utf8'));
}

function b64url(value: object): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}
const TOKEN = `${b64url({ alg: 'none' })}.${b64url({ exp: NOW / 1000 + 86_400 })}.sig`;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** Routes by path prefix; unmatched paths return 404. */
function provider(routes: Record<string, (url: URL) => Response>) {
  const urls: URL[] = [];
  const fetchImpl = vi.fn((input: string | URL | Request) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.pathname === TOKEN_PATH) return Promise.resolve(new Response(TOKEN));
    urls.push(url);
    const match = Object.keys(routes)
      .toSorted((a, b) => b.length - a.length)
      .find((prefix) => url.pathname.startsWith(prefix));
    return Promise.resolve(match ? routes[match]!(url) : new Response(null, { status: 404 }));
  }) as unknown as typeof fetch;
  const p = new PersonalApiProvider({
    apiKey: 'synthetic-test-key',
    http: { fetch: fetchImpl, sleep: async () => undefined, random: () => 0, maxRetries: 0 },
    now: () => NOW,
  });
  return { p, urls };
}

const range = { startDate: '2026-11-29', endDate: '2026-12-01' };
const day = { startDate: '2026-12-01', endDate: '2026-12-01' };
const q = { range, timeZone: 'UTC' };

describe('toIsoInstant', () => {
  it('accepts epoch milliseconds, numeric strings and offset-less UTC strings', () => {
    expect(toIsoInstant(1796083200000)).toBe('2026-12-01T00:00:00.000Z');
    expect(toIsoInstant('1796083200000')).toBe('2026-12-01T00:00:00.000Z');
    expect(toIsoInstant('2026-12-01 16:30:00')).toBe('2026-12-01T16:30:00.000Z');
    expect(toIsoInstant('2026-12-01T16:30:00.0')).toBe('2026-12-01T16:30:00.000Z');
    expect(toIsoInstant('2026-12-01T16:30:00+01:00')).toBe('2026-12-01T15:30:00.000Z');
  });

  it('returns null for missing or unusable values', () => {
    expect(toIsoInstant(null)).toBeNull();
    expect(toIsoInstant('')).toBeNull();
    expect(toIsoInstant('not a date')).toBeNull();
    expect(toIsoInstant(0)).toBeNull();
  });
});

describe('readings', () => {
  it('follows column descriptors and skips gaps and negative sentinels', () => {
    const rows = [
      [-2, 1796083200000],
      [40, 1796083320000],
      [null, 1796083440000],
    ];
    const out = readings(
      rows,
      [
        { index: 1, key: 'timestamp' },
        { index: 0, key: 'heartrate' },
      ],
      'heartrate',
    );
    expect(out).toEqual([{ timestamp: '2026-12-01T00:02:00.000Z', value: 40 }]);
  });
});

describe('PersonalApiProvider metrics', () => {
  it('maps sleep, drops empty nights and reads the overall score', async () => {
    const { p, urls } = provider({ [SLEEP_PATH]: () => json(fixture('sleep')) });
    const nights = await p.getSleep(q);
    expect(urls[0]!.searchParams.get('startDate')).toBe('2026-11-29');
    expect(nights.map((n) => n.date)).toEqual(['2026-11-30', '2026-12-01']);
    expect(nights[0]).toEqual({
      date: '2026-11-30',
      startTime: new Date(1795991400000).toISOString(),
      endTime: new Date(1796020200000).toISOString(),
      durationSeconds: 27000,
      deepSeconds: 5400,
      lightSeconds: 14400,
      remSeconds: 7200,
      awakeSeconds: 1800,
      sleepScore: 81,
    });
    expect(nights[1]!.startTime).toBe('2026-11-30T23:30:00.000Z');
    expect(nights[1]!.sleepScore).toBeNull();
    for (const n of nights) sleepSchema.parse(n);
  });

  it('chunks sleep requests to 31 days', async () => {
    const { p, urls } = provider({ [SLEEP_PATH]: () => json([]) });
    await p.getSleep({ range: { startDate: '2026-09-01', endDate: '2026-11-29' }, timeZone: 'UTC' });
    expect(urls.map((u) => u.searchParams.get('endDate'))).toEqual(['2026-10-01', '2026-11-01', '2026-11-29']);
  });

  it('derives Body Battery highest and lowest from readings, samples only on request', async () => {
    const { p } = provider({ [BODY_BATTERY_PATH]: () => json(fixture('body-battery')) });
    const [bb] = await p.getBodyBattery({ range: day, timeZone: 'UTC', includeSamples: true });
    expect(bb).toMatchObject({ date: '2026-12-01', charged: 55, drained: 48, highest: 77, lowest: 22 });
    expect(bb!.samples).toHaveLength(3);
    bodyBatterySchema.parse(bb);
    const [noSamples] = await p.getBodyBattery({ range: day, timeZone: 'UTC' });
    expect(noSamples).not.toHaveProperty('samples');
  });

  it('requests heart rate once per day and skips empty days', async () => {
    const { p, urls } = provider({
      [HEART_RATE_PATH]: (url) =>
        url.searchParams.get('date') === '2026-12-01'
          ? json(fixture('heart-rate'))
          : new Response(null, { status: 204 }),
    });
    const days = await p.getHeartRate(q);
    expect(urls.map((u) => u.searchParams.get('date') ?? '').toSorted()).toEqual([
      '2026-11-29',
      '2026-11-30',
      '2026-12-01',
    ]);
    expect(days).toEqual([{ date: '2026-12-01', restingBpm: 51, averageBpm: 60, minBpm: 46, maxBpm: 141 }]);
    heartRateDaySchema.parse(days[0]);
  });

  it('includes heart rate samples only for a single day', async () => {
    const { p } = provider({ [HEART_RATE_PATH]: () => json(fixture('heart-rate')) });
    const [one] = await p.getHeartRate({ range: day, timeZone: 'UTC', includeSamples: true });
    expect(one!.samples).toHaveLength(3);
  });

  it('maps HRV summaries and treats an empty response as no data', async () => {
    const { p, urls } = provider({ [HRV_PATH]: () => json(fixture('hrv')) });
    const nights = await p.getHrv(q);
    expect(urls[0]!.pathname).toBe(`${HRV_PATH}/2026-11-29/2026-12-01`);
    expect(nights[0]).toEqual({
      date: '2026-11-30',
      lastNightAverageMs: 47,
      weeklyAverageMs: 44,
      baselineLowMs: 38,
      baselineHighMs: 52,
      status: 'balanced',
    });
    expect(nights[1]).toMatchObject({ lastNightAverageMs: null, status: null, weeklyAverageMs: 43 });
    for (const n of nights) hrvNightSchema.parse(n);

    const empty = provider({ [HRV_PATH]: () => new Response(null, { status: 204 }) });
    await expect(empty.p.getHrv(q)).resolves.toEqual([]);
  });

  it('maps stress and drops sentinel-only days', async () => {
    const { p, urls } = provider({ [STRESS_PATH]: () => json(fixture('stress')) });
    const days = await p.getStress(q);
    expect(urls[0]!.pathname).toBe(`${STRESS_PATH}/2026-11-29/2026-12-01`);
    expect(days).toEqual([{ date: '2026-11-30', averageLevel: 31, maxLevel: null }]);
    stressDaySchema.parse(days[0]);
  });

  it('maps steps and treats all-zero days as missing', async () => {
    const { p } = provider({ [STEPS_PATH]: () => json(fixture('steps')) });
    const days = await p.getSteps(q);
    expect(days.map((d) => d.date)).toEqual(['2026-11-29', '2026-12-01']);
    expect(days[0]).toEqual({ date: '2026-11-29', steps: 9100, distanceMeters: 6900, goal: 8000 });
    for (const d of days) stepsDaySchema.parse(d);
  });

  it('chunks steps requests to 28 days', async () => {
    const { p, urls } = provider({ [STEPS_PATH]: () => json([]) });
    await p.getSteps({ range: { startDate: '2026-11-01', endDate: '2026-12-01' }, timeZone: 'UTC' });
    expect(urls.map((u) => u.pathname)).toEqual([
      `${STEPS_PATH}/2026-11-01/2026-11-28`,
      `${STEPS_PATH}/2026-11-29/2026-12-01`,
    ]);
  });

  it('maps weight in kilograms, converting gram payloads and skipping empty entries', async () => {
    const { p } = provider({ [WEIGHT_PATH]: () => json(fixture('weight')) });
    const m = await p.getWeight(q);
    expect(m).toEqual([
      {
        date: '2026-11-30',
        timestamp: new Date(1796022000000).toISOString(),
        weightKg: 70.5,
        bmi: 22.1,
        bodyFatPercent: 18.2,
      },
      {
        date: '2026-12-01',
        timestamp: new Date(1796108400000).toISOString(),
        weightKg: 70.2,
        bmi: null,
        bodyFatPercent: null,
      },
    ]);
    for (const x of m) weightMeasurementSchema.parse(x);
  });

  it('lists activities with offset paging and detects another page', async () => {
    const { p, urls } = provider({ [ACTIVITIES_PATH]: () => json(fixture('activities')) });
    const page = await p.listActivities({ ...q, offset: 20, limit: 2, activityType: 'running' });
    const params = urls[0]!.searchParams;
    expect(params.get('start')).toBe('20');
    expect(params.get('limit')).toBe('3');
    expect(params.get('activityType')).toBe('running');
    expect(params.get('startDate')).toBe('2026-11-29');
    expect(page.hasMore).toBe(true);
    expect(page.total).toBeNull();
    expect(page.items).toHaveLength(2);
    expect(page.items[0]).toEqual({
      id: '1000000002',
      type: 'running',
      name: 'Evening Run',
      startTime: '2026-12-01T16:30:00.000Z',
      durationSeconds: 2700.5,
      distanceMeters: 8012.4,
      calories: 540,
      averageHeartRateBpm: 148,
      maxHeartRateBpm: 171,
    });
    // Zero distance on a strength session is "not applicable", not a measured zero.
    expect(page.items[1]).toMatchObject({ type: 'strength_training', distanceMeters: null });
    for (const a of page.items) activitySchema.parse(a);

    const last = await p.listActivities({ ...q, offset: 0, limit: 5 });
    expect(last.hasMore).toBe(false);
    expect(last.items).toHaveLength(3);
  });

  it('maps activity details and returns null for unknown ids', async () => {
    const { p, urls } = provider({
      [`${ACTIVITY_PATH}/1000000002`]: () => json(fixture('activity')),
    });
    const details = await p.getActivityDetails('1000000002');
    expect(details).toMatchObject({
      id: '1000000002',
      type: 'running',
      startTime: '2026-12-01T16:30:00.000Z',
      elevationGainMeters: 64,
      averageSpeedMps: 2.967,
      trainingEffectAerobic: 3.1,
      trainingEffectAnaerobic: 0.8,
      laps: null,
    });
    activityDetailsSchema.parse(details);

    await expect(p.getActivityDetails('999')).resolves.toBeNull();
    const before = urls.length;
    await expect(p.getActivityDetails('not-numeric')).resolves.toBeNull();
    expect(urls).toHaveLength(before);
  });

  it('rejects unexpected payload shapes', async () => {
    const { p } = provider({ [STEPS_PATH]: () => json({ unexpected: true }) });
    await expect(p.getSteps(q)).rejects.toMatchObject({ code: 'UPSTREAM_INVALID_RESPONSE' });
  });

  it('serves every tool through the health service', async () => {
    const { p } = provider({
      [SLEEP_PATH]: () => json(fixture('sleep')),
      [BODY_BATTERY_PATH]: () => json(fixture('body-battery')),
      [HEART_RATE_PATH]: () => json(fixture('heart-rate')),
      [HRV_PATH]: () => json(fixture('hrv')),
      [STRESS_PATH]: () => json(fixture('stress')),
      [STEPS_PATH]: () => json(fixture('steps')),
      [WEIGHT_PATH]: () => json(fixture('weight')),
      [ACTIVITIES_PATH]: () => json(fixture('activities')),
      [`${ACTIVITY_PATH}/1000000002`]: () => json(fixture('activity')),
    });
    const s = makeService(p);
    expect((await s.getSleep('2026-12-01')).data?.durationSeconds).toBe(21600);
    expect((await s.getBodyBattery('2026-12-01')).data?.highest).toBe(77);
    expect((await s.getHeartRate('2026-12-01', '2026-12-01')).data.days).toHaveLength(1);
    expect((await s.getHrv('2026-11-29', '2026-12-01')).data.days).toHaveLength(2);
    expect((await s.getStress('2026-11-29', '2026-12-01')).data.days).toHaveLength(1);
    expect((await s.getSteps('2026-11-29', '2026-12-01')).data.totalSteps).toBe(13421);
    expect((await s.getWeight('2026-11-29', '2026-12-01')).data.measurements).toHaveLength(2);
    const acts = await s.getActivities({ startDate: '2026-11-29', endDate: '2026-12-01' });
    expect(acts.data.activities).toHaveLength(3);
    expect(acts.source).toBe('garmin');
    expect((await s.getActivityDetails('1000000002')).data.name).toBe('Evening Run');
  });
});
