import { describe, expect, it, vi } from 'vitest';
import { MockGarminProvider } from '../../src/garmin/mock.js';
import type { GarminProvider } from '../../src/garmin/provider.js';
import { AppError } from '../../src/utils/errors.js';
import { makeService, TZ } from '../helpers.js';

/** Provider with no data at all, every method spy-able. */
function emptyProvider(overrides: Partial<GarminProvider> = {}): GarminProvider {
  const base = new MockGarminProvider({ timeZone: TZ });
  return Object.assign(Object.create(base) as GarminProvider, {
    id: 'garmin',
    synthetic: false,
    getDailySummaries: vi.fn(async () => []),
    getSleep: vi.fn(async () => []),
    getHeartRate: vi.fn(async () => []),
    getWeight: vi.fn(async () => []),
    ...overrides,
  });
}

async function code(p: Promise<unknown>): Promise<string> {
  try {
    await p;
    return 'ok';
  } catch (e) {
    return e instanceof AppError ? e.code : 'other';
  }
}

describe('HealthService', () => {
  it('returns a daily summary envelope with synthetic warnings', async () => {
    const env = await makeService().getDailySummary('2026-11-30');
    expect(env).toMatchObject({
      source: 'mock',
      synthetic: true,
      timezone: TZ,
      period: { startDate: '2026-11-30', endDate: '2026-11-30' },
      partial: false,
      coverage: { requestedDays: 1, daysWithData: 1 },
    });
    expect(env.warnings[0]).toMatch(/Synthetic/);
    expect(env.data?.date).toBe('2026-11-30');
    expect(env.fetchedAt).toBe('2026-12-01T12:00:00.000Z');
  });

  it('defaults to today in the configured zone', async () => {
    const env = await makeService().getDailySummary();
    expect(env.period.startDate).toBe('2026-12-01');
  });

  it('reports missing data as null with explanation, not zero', async () => {
    const env = await makeService(emptyProvider()).getDailySummary('2026-11-30');
    expect(env.data).toBeNull();
    expect(env.partial).toBe(true);
    expect(env.missingMetrics).toEqual(['daily summary']);
    expect(env.warnings.join(' ')).toMatch(/not have synced/);
    expect(env.synthetic).toBe(false);
  });

  it('lists null fields as missing metrics', async () => {
    const provider = emptyProvider({
      getSleep: async () => [
        {
          date: '2026-11-30',
          startTime: null,
          endTime: null,
          durationSeconds: 25_000,
          deepSeconds: null,
          lightSeconds: null,
          remSeconds: null,
          awakeSeconds: null,
          sleepScore: null,
        },
      ],
    });
    const env = await makeService(provider).getSleep('2026-11-30');
    expect(env.data?.durationSeconds).toBe(25_000);
    expect(env.missingMetrics).toContain('sleepScore');
    expect(env.missingMetrics).not.toContain('durationSeconds');
  });

  it('computes coverage, partial flag and derived statistics for ranges', async () => {
    const provider = emptyProvider({
      getHeartRate: async () => [
        { date: '2026-11-28', restingBpm: 50, averageBpm: 70, minBpm: 45, maxBpm: 150 },
        { date: '2026-11-30', restingBpm: null, averageBpm: 74, minBpm: 46, maxBpm: 160 },
      ],
    });
    const env = await makeService(provider).getHeartRate('2026-11-28', '2026-11-30');
    expect(env.coverage).toEqual({ requestedDays: 3, daysWithData: 2 });
    expect(env.partial).toBe(true);
    expect(env.data.statistics.derived).toBe(true);
    expect(env.data.statistics.values.restingBpm).toMatchObject({ count: 1, missing: 1, mean: 50 });
    expect(env.data.statistics.values.averageBpm).toMatchObject({ count: 2, mean: 72, unit: 'bpm' });
  });

  it('rejects samples for multi-day ranges', async () => {
    expect(await code(makeService().getHeartRate('2026-11-29', '2026-11-30', true))).toBe('INVALID_INPUT');
    const env = await makeService().getHeartRate('2026-11-30', '2026-11-30', true);
    expect(env.data.days[0]?.samples?.length).toBe(96);
  });

  it('rejects excessive ranges instead of truncating', async () => {
    expect(await code(makeService(undefined, { maxRangeDays: 7 }).getSteps('2026-11-01', '2026-11-30'))).toBe(
      'INVALID_INPUT',
    );
  });

  it('caches provider calls and does not cache failures', async () => {
    const getDailySummaries = vi
      .fn()
      .mockRejectedValueOnce(new AppError('UPSTREAM_UNAVAILABLE', 'down'))
      .mockResolvedValue([]);
    const service = makeService(emptyProvider({ getDailySummaries }));
    expect(await code(service.getDailySummary('2026-11-30'))).toBe('UPSTREAM_UNAVAILABLE');
    await service.getDailySummary('2026-11-30');
    await service.getDailySummary('2026-11-30');
    expect(getDailySummaries).toHaveBeenCalledTimes(2);
  });

  it('rejects malformed provider output', async () => {
    const provider = emptyProvider({ getDailySummaries: async () => [{ date: '2026-11-30', steps: 'many' }] as never });
    expect(await code(makeService(provider).getDailySummary('2026-11-30'))).toBe('UPSTREAM_INVALID_RESPONSE');
  });

  it('refuses unsupported metrics', async () => {
    const service = makeService(new MockGarminProvider({ capabilities: ['steps'] }));
    expect(service.supports('hrv')).toBe(false);
    expect(await code(service.getHrv())).toBe('NOT_SUPPORTED');
  });

  it('reports absent weight explicitly', async () => {
    const env = await makeService(emptyProvider()).getWeight('2026-11-01', '2026-11-30');
    expect(env.data.measurements).toEqual([]);
    expect(env.missingMetrics).toEqual(['weight']);
    expect(env.data.statistics.values.weightKg?.mean).toBeNull();
  });

  describe('activities', () => {
    it('paginates with opaque cursors and reports totals', async () => {
      const service = makeService();
      const first = await service.getActivities({ startDate: '2026-10-01', endDate: '2026-11-30', limit: 5 });
      expect(first.data.activities).toHaveLength(5);
      expect(first.data.pagination.hasMore).toBe(true);
      expect(first.data.pagination.total).toBeGreaterThan(5);
      const cursor = first.data.pagination.nextCursor ?? '';
      const second = await service.getActivities({ startDate: '2026-10-01', endDate: '2026-11-30', limit: 5, cursor });
      expect(second.data.pagination.offset).toBe(5);
      const ids = new Set([...first.data.activities, ...second.data.activities].map((a) => a.id));
      expect(ids.size).toBe(10);
    });

    it('rejects cursors from a different query', async () => {
      const service = makeService();
      const first = await service.getActivities({ startDate: '2026-10-01', endDate: '2026-11-30', limit: 5 });
      const cursor = first.data.pagination.nextCursor ?? '';
      expect(
        await code(service.getActivities({ startDate: '2026-10-02', endDate: '2026-11-30', limit: 5, cursor })),
      ).toBe('INVALID_INPUT');
      expect(
        await code(service.getActivities({ startDate: '2026-10-01', endDate: '2026-11-30', cursor: 'garbage' })),
      ).toBe('INVALID_INPUT');
    });

    it('normalizes and filters by activity type', async () => {
      const env = await makeService().getActivities({
        startDate: '2026-10-01',
        endDate: '2026-11-30',
        activityType: 'Strength Training',
        limit: 50,
      });
      expect(env.data.activities.length).toBeGreaterThan(0);
      expect(env.data.activities.every((a) => a.type === 'strength_training')).toBe(true);
    });

    it('validates limits and ids, and returns details for listed activities', async () => {
      const service = makeService();
      expect(await code(service.getActivities({ startDate: '2026-11-01', endDate: '2026-11-30', limit: 500 }))).toBe(
        'INVALID_INPUT',
      );
      expect(await code(service.getActivityDetails('../etc/passwd'))).toBe('INVALID_INPUT');
      expect(await code(service.getActivityDetails('mock-20261130-9'))).toBe('NOT_FOUND');
      const list = await service.getActivities({ startDate: '2026-11-01', endDate: '2026-11-30', limit: 1 });
      const activity = list.data.activities[0];
      expect(activity).toBeDefined();
      const details = await service.getActivityDetails(activity?.id ?? '');
      expect(details.data).toMatchObject({ id: activity?.id, startTime: activity?.startTime });
      expect(details.missingMetrics).toContain('laps');
    });
  });
});
