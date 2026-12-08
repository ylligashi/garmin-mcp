import { addDays, eachDate, startOfLocalDay } from '../utils/dates.js';
import type { ActivityPage, ActivityQuery, DayQuery, GarminProvider } from './provider.js';
import {
  METRICS,
  type Activity,
  type ActivityDetails,
  type BodyBattery,
  type DailySummary,
  type FitnessAge,
  type HeartRateDay,
  type HrvNight,
  type Metric,
  type Sample,
  type Sleep,
  type StepsDay,
  type StressDay,
  type Vo2MaxDay,
  type WeightMeasurement,
} from './types.js';

/** FNV-1a 32-bit hash. */
function hash(input: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** Deterministic PRNG (mulberry32) seeded per metric and date. */
function rng(seed: string): () => number {
  let a = hash(seed);
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function between(r: () => number, min: number, max: number): number {
  return Math.round(min + r() * (max - min));
}

const ACTIVITY_TYPES = ['running', 'strength_training', 'cycling', 'walking', 'hiit'] as const;

export interface MockProviderOptions {
  /** Restrict capabilities, e.g. to simulate a device without HRV. */
  capabilities?: Metric[];
  /** Zone used when looking up an activity by id (no query zone is available). */
  timeZone?: string;
}

/**
 * Synthetic, deterministic provider for development and tests. Output depends
 * only on the date, so repeated calls are stable. Includes deliberate gaps
 * (missing days and null fields) to exercise missing-data handling.
 */
export class MockGarminProvider implements GarminProvider {
  readonly id = 'mock';
  readonly synthetic = true;
  readonly capabilities: ReadonlySet<Metric>;
  private readonly timeZone: string;

  constructor(options: MockProviderOptions = {}) {
    this.capabilities = new Set(options.capabilities ?? METRICS);
    this.timeZone = options.timeZone ?? 'UTC';
  }

  private intradaySamples(date: string, timeZone: string, seed: string, min: number, max: number): Sample[] {
    const r = rng(`${seed}:${date}:samples`);
    const start = startOfLocalDay(date, timeZone).getTime();
    const end = startOfLocalDay(addDays(date, 1), timeZone).getTime();
    const out: Sample[] = [];
    for (let t = start; t < end; t += 15 * 60_000) {
      out.push({ timestamp: new Date(t).toISOString(), value: between(r, min, max) });
    }
    return out;
  }

  private sleepFor(date: string, timeZone: string): Sleep | null {
    const r = rng(`sleep:${date}`);
    if (r() < 0.05) return null; // watch not worn
    const deep = between(r, 3_600, 6_000);
    const light = between(r, 10_000, 14_000);
    const rem = between(r, 4_000, 7_000);
    const awake = between(r, 300, 2_400);
    const duration = deep + light + rem;
    const wake = startOfLocalDay(date, timeZone).getTime() + between(r, 6 * 3600, 8 * 3600) * 1000;
    return {
      date,
      startTime: new Date(wake - (duration + awake) * 1000).toISOString(),
      endTime: new Date(wake).toISOString(),
      durationSeconds: duration,
      deepSeconds: deep,
      lightSeconds: light,
      remSeconds: rem,
      awakeSeconds: awake,
      sleepScore: r() < 0.1 ? null : between(r, 55, 92),
    };
  }

  private heartFor(date: string): HeartRateDay {
    const r = rng(`hr:${date}`);
    return {
      date,
      restingBpm: between(r, 50, 62),
      averageBpm: between(r, 64, 78),
      minBpm: between(r, 44, 52),
      maxBpm: between(r, 120, 182),
    };
  }

  private stressFor(date: string): StressDay {
    const r = rng(`stress:${date}`);
    return { date, averageLevel: between(r, 18, 45), maxLevel: between(r, 60, 98) };
  }

  private batteryFor(date: string): BodyBattery {
    const r = rng(`bb:${date}`);
    const highest = between(r, 60, 100);
    const lowest = between(r, 5, 35);
    return { date, charged: between(r, 30, 80), drained: between(r, 40, 90), highest, lowest };
  }

  private stepsFor(date: string): StepsDay {
    const r = rng(`steps:${date}`);
    const steps = between(r, 2_500, 16_000);
    return { date, steps, distanceMeters: Math.round(steps * 0.78), goal: 8_000 };
  }

  private activitiesFor(date: string, timeZone: string): ActivityDetails[] {
    const r = rng(`act:${date}`);
    const count = r() < 0.4 ? 0 : r() < 0.85 ? 1 : 2;
    const out: ActivityDetails[] = [];
    for (let i = 0; i < count; i++) {
      const type = ACTIVITY_TYPES[between(r, 0, ACTIVITY_TYPES.length - 1)] ?? 'running';
      const duration = between(r, 1_500, 5_400);
      const hasDistance = type !== 'strength_training' && type !== 'hiit';
      const distance = hasDistance ? between(r, 2_000, 30_000) : null;
      const start = startOfLocalDay(date, timeZone).getTime() + between(r, 6, 19) * 3_600_000 + i * 60_000;
      out.push({
        id: `mock-${date.replaceAll('-', '')}-${i + 1}`,
        type,
        name: `Synthetic ${type.replace('_', ' ')}`,
        startTime: new Date(start).toISOString(),
        durationSeconds: duration,
        distanceMeters: distance,
        calories: between(r, 150, 900),
        averageHeartRateBpm: between(r, 105, 160),
        maxHeartRateBpm: between(r, 150, 188),
        elevationGainMeters: hasDistance ? between(r, 0, 400) : null,
        averageSpeedMps: distance === null ? null : Math.round((distance / duration) * 100) / 100,
        maxSpeedMps: null,
        trainingEffectAerobic: Math.round((1 + r() * 4) * 10) / 10,
        trainingEffectAnaerobic: Math.round(r() * 4 * 10) / 10,
        laps: null,
      });
    }
    return out;
  }

  async getDailySummaries(q: DayQuery): Promise<DailySummary[]> {
    return eachDate(q.range).map((date) => {
      const hr = this.heartFor(date);
      const steps = this.stepsFor(date);
      const bb = this.batteryFor(date);
      const sleep = this.sleepFor(date, q.timeZone);
      const r = rng(`daily:${date}`);
      return {
        date,
        steps: steps.steps,
        distanceMeters: steps.distanceMeters,
        activeCalories: between(r, 200, 1_200),
        totalCalories: between(r, 1_900, 3_400),
        restingHeartRateBpm: hr.restingBpm,
        minHeartRateBpm: hr.minBpm,
        maxHeartRateBpm: hr.maxBpm,
        averageStressLevel: this.stressFor(date).averageLevel,
        bodyBatteryHighest: bb.highest,
        bodyBatteryLowest: bb.lowest,
        sleepDurationSeconds: sleep?.durationSeconds ?? null,
        intensityMinutes: between(r, 0, 120),
      };
    });
  }

  async getSleep(q: DayQuery): Promise<Sleep[]> {
    return eachDate(q.range)
      .map((d) => this.sleepFor(d, q.timeZone))
      .filter((s): s is Sleep => s !== null);
  }

  async getBodyBattery(q: DayQuery): Promise<BodyBattery[]> {
    return eachDate(q.range).map((d) => ({
      ...this.batteryFor(d),
      ...(q.includeSamples ? { samples: this.intradaySamples(d, q.timeZone, 'bb', 5, 100) } : {}),
    }));
  }

  async getHeartRate(q: DayQuery): Promise<HeartRateDay[]> {
    return eachDate(q.range).map((d) => ({
      ...this.heartFor(d),
      ...(q.includeSamples ? { samples: this.intradaySamples(d, q.timeZone, 'hr', 48, 150) } : {}),
    }));
  }

  async getHrv(q: DayQuery): Promise<HrvNight[]> {
    return eachDate(q.range).flatMap((date) => {
      const r = rng(`hrv:${date}`);
      if (r() < 0.1) return [];
      return [
        {
          date,
          lastNightAverageMs: between(r, 38, 70),
          weeklyAverageMs: between(r, 45, 60),
          baselineLowMs: 42,
          baselineHighMs: 63,
          status: 'balanced',
        },
      ];
    });
  }

  async getStress(q: DayQuery): Promise<StressDay[]> {
    return eachDate(q.range).map((d) => ({
      ...this.stressFor(d),
      ...(q.includeSamples ? { samples: this.intradaySamples(d, q.timeZone, 'stress', 0, 100) } : {}),
    }));
  }

  async getSteps(q: DayQuery): Promise<StepsDay[]> {
    return eachDate(q.range).map((d) => this.stepsFor(d));
  }

  async getWeight(q: DayQuery): Promise<WeightMeasurement[]> {
    return eachDate(q.range).flatMap((date) => {
      const r = rng(`weight:${date}`);
      if (r() > 0.35) return [];
      const ts = startOfLocalDay(date, q.timeZone).getTime() + 7 * 3_600_000;
      return [
        {
          date,
          timestamp: new Date(ts).toISOString(),
          weightKg: Math.round((76 + r() * 2) * 10) / 10,
          bmi: null,
          bodyFatPercent: r() < 0.5 ? null : Math.round((16 + r() * 3) * 10) / 10,
        },
      ];
    });
  }

  async getFitnessAge(date: string): Promise<FitnessAge | null> {
    // Stable within a month so repeated calls agree.
    const r = rng(`fitness-age:${date.slice(0, 7)}`);
    const fitnessAge = Math.round((30 + r() * 4) * 10) / 10;
    return {
      date,
      fitnessAge,
      chronologicalAge: 35,
      achievableFitnessAge: Math.round((fitnessAge - 1.5) * 10) / 10,
      previousFitnessAge: Math.round((fitnessAge - 0.3) * 10) / 10,
      lastUpdated: `${date}T06:00:00.000Z`,
      invalidReason: null,
      components: [
        {
          key: 'rhr',
          value: between(r, 46, 56),
          targetValue: 46,
          improvementValue: null,
          potentialAge: null,
          priority: 2,
          stale: false,
          lastMeasurementDate: date,
        },
        {
          key: 'vigorousDaysAvg',
          value: Math.round(r() * 20) / 10,
          targetValue: 3,
          improvementValue: null,
          potentialAge: fitnessAge - 1,
          priority: 1,
          stale: false,
          lastMeasurementDate: date,
        },
        {
          key: 'bmi',
          value: Math.round((22 + r()) * 10) / 10,
          targetValue: null,
          improvementValue: null,
          potentialAge: null,
          priority: 3,
          stale: r() < 0.3,
          lastMeasurementDate: null,
        },
      ],
    };
  }

  async getVo2Max(q: DayQuery): Promise<Vo2MaxDay[]> {
    return eachDate(q.range).flatMap((date) => {
      const r = rng(`vo2:${date}`);
      if (r() < 0.4) return [];
      return [{ date, generic: Math.round((50 + r() * 3) * 10) / 10, cycling: r() < 0.7 ? null : between(r, 46, 50) }];
    });
  }

  async listActivities(q: ActivityQuery): Promise<ActivityPage> {
    const all: Activity[] = eachDate(q.range)
      .flatMap((d) => this.activitiesFor(d, q.timeZone))
      .filter((a) => !q.activityType || a.type === q.activityType)
      .map(
        ({
          id,
          type,
          name,
          startTime,
          durationSeconds,
          distanceMeters,
          calories,
          averageHeartRateBpm,
          maxHeartRateBpm,
        }) => ({
          id,
          type,
          name,
          startTime,
          durationSeconds,
          distanceMeters,
          calories,
          averageHeartRateBpm,
          maxHeartRateBpm,
        }),
      )
      .sort((a, b) => b.startTime.localeCompare(a.startTime));
    const items = all.slice(q.offset, q.offset + q.limit);
    return { items, total: all.length, hasMore: q.offset + items.length < all.length };
  }

  async getActivityDetails(activityId: string): Promise<ActivityDetails | null> {
    const m = /^mock-(\d{4})(\d{2})(\d{2})-\d+$/.exec(activityId);
    if (!m) return null;
    const date = `${m[1]}-${m[2]}-${m[3]}`;
    return this.activitiesFor(date, this.timeZone).find((a) => a.id === activityId) ?? null;
  }
}
