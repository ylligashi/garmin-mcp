import { describe, expect, it } from 'vitest';
import { MockGarminProvider } from '../../src/garmin/mock.js';
import type { GarminProvider } from '../../src/garmin/provider.js';
import type { DailySummary, Sleep } from '../../src/garmin/types.js';
import { localClock, minutesFromMidnight } from '../../src/utils/dates.js';
import { AppError } from '../../src/utils/errors.js';
import { makeService, TZ } from '../helpers.js';

function summary(date: string, steps: number | null, restingHeartRateBpm: number | null): DailySummary {
  return {
    date,
    steps,
    distanceMeters: null,
    activeCalories: null,
    totalCalories: null,
    restingHeartRateBpm,
    minHeartRateBpm: null,
    maxHeartRateBpm: null,
    averageStressLevel: null,
    bodyBatteryHighest: null,
    bodyBatteryLowest: null,
    sleepDurationSeconds: null,
    intensityMinutes: null,
  };
}

function night(date: string, start: string, end: string, durationSeconds: number, sleepScore: number | null): Sleep {
  return {
    date,
    startTime: start,
    endTime: end,
    durationSeconds,
    deepSeconds: null,
    lightSeconds: null,
    remSeconds: null,
    awakeSeconds: null,
    sleepScore,
  };
}

/** A stub provider that returns fixed rows filtered to the requested range. */
function stub(rows: { summaries: DailySummary[]; sleep: Sleep[] | Error }): GarminProvider {
  const base = new MockGarminProvider({ timeZone: TZ });
  const inRange = <T extends { date: string }>(items: T[], r: { startDate: string; endDate: string }) =>
    items.filter((i) => i.date >= r.startDate && i.date <= r.endDate);
  return Object.assign(Object.create(base) as GarminProvider, {
    id: 'garmin',
    synthetic: false,
    getDailySummaries: async (q: { range: { startDate: string; endDate: string } }) => inRange(rows.summaries, q.range),
    getSleep: async (q: { range: { startDate: string; endDate: string } }) => {
      if (rows.sleep instanceof Error) throw rows.sleep;
      return inRange(rows.sleep, q.range);
    },
  });
}

describe('clock helpers', () => {
  it('formats local clock time and wraps evening bedtimes before midnight', () => {
    expect(localClock('2026-11-30T22:15:00.000Z', TZ)).toBe('23:15');
    expect(localClock(null, TZ)).toBeNull();
    expect(localClock('not a date', TZ)).toBeNull();
    expect(minutesFromMidnight('23:15', true)).toBe(-45);
    expect(minutesFromMidnight('00:30', true)).toBe(30);
    expect(minutesFromMidnight('07:05', false)).toBe(425);
    expect(minutesFromMidnight(null, false)).toBeNull();
  });
});

describe('get_sleep_patterns', () => {
  it('defaults to the 7 nights ending today and reports local bedtimes', async () => {
    const result = await makeService().getSleepPatterns();
    expect(result.period).toEqual({ startDate: '2026-11-25', endDate: '2026-12-01' });
    expect(result.data.days.length).toBeGreaterThan(0);
    for (const n of result.data.days) {
      if (n.startTime) expect(n.bedtimeLocal).toMatch(/^\d{2}:\d{2}$/);
    }
    expect(result.data.statistics.values.durationSeconds?.unit).toBe('s');
    expect(result.data.statistics.values.bedtimeMinutesFromMidnight).toBeDefined();
  });

  it('averages bedtimes across midnight correctly', async () => {
    const provider = stub({
      summaries: [],
      sleep: [
        night('2026-11-30', '2026-11-29T22:30:00.000Z', '2026-11-30T06:00:00.000Z', 27000, 80),
        night('2026-12-01', '2026-11-30T23:30:00.000Z', '2026-12-01T06:30:00.000Z', 25200, null),
      ],
    });
    const result = await makeService(provider).getSleepPatterns('2026-11-30', '2026-12-01');
    expect(result.data.days.map((n) => n.bedtimeLocal)).toEqual(['23:30', '00:30']);
    expect(result.data.statistics.values.bedtimeMinutesFromMidnight?.mean).toBe(0);
    expect(result.data.statistics.values.sleepScore).toMatchObject({ count: 1, missing: 1, mean: 80 });
  });

  it('rejects ranges longer than the configured maximum', async () => {
    const service = makeService(undefined, { maxRangeDays: 5 });
    await expect(service.getSleepPatterns()).rejects.toBeInstanceOf(AppError);
  });
});

describe('get_weekly_summary', () => {
  it('joins sleep into the week and compares with the 28 days before', async () => {
    const summaries = [
      // Baseline: 2026-10-28 .. 2026-11-24, steps 8000, resting HR 60.
      ...Array.from({ length: 28 }, (_, i) =>
        summary(`2026-${i < 4 ? '10' : '11'}-${String(i < 4 ? 28 + i : i - 3).padStart(2, '0')}`, 8000, 60),
      ),
      // Week: 2026-11-25 .. 2026-12-01, steps 10000, resting HR 57 (one day missing).
      ...['2026-11-25', '2026-11-26', '2026-11-27', '2026-11-28', '2026-11-29', '2026-11-30'].map((d) =>
        summary(d, 10000, 57),
      ),
    ];
    const sleep = [night('2026-11-30', '2026-11-29T22:00:00.000Z', '2026-11-30T05:30:00.000Z', 27000, 82)];
    const result = await makeService(stub({ summaries, sleep })).getWeeklySummary();

    expect(result.period).toEqual({ startDate: '2026-11-25', endDate: '2026-12-01' });
    expect(result.data.days).toHaveLength(6);
    expect(result.data.totals.steps).toBe(60000);
    expect(result.data.days.find((d) => d.date === '2026-11-30')).toMatchObject({
      sleepDurationSeconds: 27000,
      sleepScore: 82,
    });
    expect(result.data.baseline).toEqual({
      period: { startDate: '2026-10-28', endDate: '2026-11-24' },
      daysWithData: 28,
    });
    expect(result.data.comparison.steps).toMatchObject({
      weekMean: 10000,
      baselineMean: 8000,
      difference: 2000,
      percentChange: 25,
    });
    expect(result.data.comparison.restingHeartRateBpm?.difference).toBe(-3);
    expect(result.data.comparison.sleepScore?.baselineMean).toBeNull();
    expect(result.partial).toBe(true);
    expect(result.coverage).toEqual({ requestedDays: 7, daysWithData: 6 });
    expect(result.missingMetrics).toContain('averageStressLevel');
  });

  it('still answers when sleep fails, with a warning', async () => {
    const provider = stub({
      summaries: [summary('2026-12-01', 5000, 58)],
      sleep: new AppError('UPSTREAM_UNAVAILABLE', 'down'),
    });
    const result = await makeService(provider).getWeeklySummary('2026-12-01');
    expect(result.data.days).toHaveLength(1);
    expect(result.warnings.some((w) => w.includes('Sleep could not be loaded'))).toBe(true);
    expect(result.warnings.some((w) => w.includes('baseline days'))).toBe(true);
  });

  it('works with the synthetic provider', async () => {
    const result = await makeService().getWeeklySummary();
    expect(result.synthetic).toBe(true);
    expect(result.data.days).toHaveLength(7);
    expect(result.data.comparison.steps?.weekMean).not.toBeNull();
  });
});
