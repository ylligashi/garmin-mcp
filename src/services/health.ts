import { z } from 'zod';
import type { MemoryCache } from '../cache/memory.js';
import type { GarminProvider } from '../garmin/provider.js';
import {
  activityDetailsSchema,
  activitySchema,
  bodyBatterySchema,
  dailySummarySchema,
  fitnessAgeSchema,
  heartRateDaySchema,
  hrvNightSchema,
  normalizeActivityType,
  sleepSchema,
  stepsDaySchema,
  stressDaySchema,
  vo2MaxDaySchema,
  weightMeasurementSchema,
  type Activity,
  type ActivityDetails,
  type BodyBattery,
  type DailySummary,
  type FitnessAge,
  type HeartRateDay,
  type HrvNight,
  type Metric,
  type Sleep,
  type StepsDay,
  type StressDay,
  type Vo2MaxDay,
  type WeightMeasurement,
} from '../garmin/types.js';
import {
  addDays,
  daysInRange,
  eachDate,
  localClock,
  localDate,
  minutesFromMidnight,
  resolveDate,
  resolveRange,
  type DateRange,
} from '../utils/dates.js';
import { AppError, toAppError } from '../utils/errors.js';
import { round, summarize, sum, type SummaryStatistics } from '../utils/statistics.js';
import { fieldsMissingEverywhere, type Envelope } from './envelope.js';

export interface HealthServiceOptions {
  provider: GarminProvider;
  cache: MemoryCache;
  timeZone: string;
  maxRangeDays: number;
  ttlOverrideSeconds?: number | undefined;
  now?: () => Date;
}

type TtlClass = 'current' | 'daily' | 'sleep' | 'historical';
const DEFAULT_TTL_SECONDS: Record<TtlClass, number> = { current: 120, daily: 300, sleep: 900, historical: 3600 };

export const ACTIVITY_LIMIT_DEFAULT = 20;
export const ACTIVITY_LIMIT_MAX = 50;
const ACTIVITY_ID = /^[A-Za-z0-9_-]{1,64}$/;

export interface Statistic extends SummaryStatistics {
  unit: string;
}

export interface DerivedStatistics {
  derived: true;
  method: string;
  values: Record<string, Statistic>;
}

export interface DaysData<T> {
  days: T[];
  statistics: DerivedStatistics;
}

export interface ActivitiesData {
  activities: Activity[];
  pagination: {
    offset: number;
    limit: number;
    returned: number;
    total: number | null;
    hasMore: boolean;
    nextCursor: string | null;
  };
}

export interface SleepNight extends Sleep {
  bedtimeLocal: string | null;
  wakeTimeLocal: string | null;
}

export interface WeeklyDay {
  date: string;
  steps: number | null;
  distanceMeters: number | null;
  activeCalories: number | null;
  intensityMinutes: number | null;
  restingHeartRateBpm: number | null;
  averageStressLevel: number | null;
  bodyBatteryHighest: number | null;
  bodyBatteryLowest: number | null;
  sleepDurationSeconds: number | null;
  sleepScore: number | null;
}

export interface MetricComparison {
  unit: string;
  weekMean: number | null;
  baselineMean: number | null;
  difference: number | null;
  percentChange: number | null;
}

export interface WeeklySummaryData {
  days: WeeklyDay[];
  totals: {
    steps: number | null;
    distanceMeters: number | null;
    activeCalories: number | null;
    intensityMinutes: number | null;
  };
  statistics: DerivedStatistics;
  baseline: { period: DateRange; daysWithData: number };
  comparison: Record<string, MetricComparison>;
}

/** Days in a weekly summary, and how many preceding days form its baseline. */
const WEEK_DAYS = 7;
const BASELINE_DAYS = 28;
const PATTERN_DEFAULT_NIGHTS = 7;

const WEEKLY_METRICS: ReadonlyArray<[keyof Omit<WeeklyDay, 'date'>, string]> = [
  ['steps', 'steps'],
  ['distanceMeters', 'm'],
  ['activeCalories', 'kcal'],
  ['intensityMinutes', 'min'],
  ['restingHeartRateBpm', 'bpm'],
  ['averageStressLevel', 'stress level (0-100)'],
  ['bodyBatteryHighest', 'Body Battery (0-100)'],
  ['bodyBatteryLowest', 'Body Battery (0-100)'],
  ['sleepDurationSeconds', 's'],
  ['sleepScore', 'score (0-100)'],
];

const WEEKLY_METHOD =
  'Calculated by this server. `statistics` covers the 7 requested days; `comparison` compares their mean with the mean of the 28 days before them. Days without a value are excluded.';

export interface FitnessAgeData extends FitnessAge {
  derived: {
    derived: true;
    method: string;
    changeSincePrevious: number | null;
    yearsVersusActualAge: number | null;
  };
}

const VO2_DEFAULT_DAYS = 30;

interface Fetched<T> {
  value: T;
  fetchedAt: string;
}

const STATS_METHOD =
  'Calculated by this server from the returned days: mean/min/max over days with a value; days without a value are excluded and counted as missing.';

function stats(unit: string, values: Array<number | null | undefined>): Statistic {
  return { unit, ...summarize(values) };
}

function encodeCursor(offset: number, key: string): string {
  return Buffer.from(JSON.stringify({ o: offset, k: key })).toString('base64url');
}

function decodeCursor(cursor: string, key: string): number {
  try {
    const parsed = z
      .object({ o: z.number().int().min(0).max(100_000), k: z.string() })
      .parse(JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')));
    if (parsed.k !== key) throw new Error('cursor does not match query');
    return parsed.o;
  } catch {
    throw new AppError(
      'INVALID_INPUT',
      'cursor is invalid or does not belong to this query. Repeat the query without a cursor.',
    );
  }
}

function validate<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) {
    throw new AppError('UPSTREAM_INVALID_RESPONSE', 'Provider returned data in an unexpected shape.');
  }
  return result.data;
}

/**
 * Transport-independent service layer: validation, defaults, caching,
 * normalization checks, coverage reporting and derived statistics. MCP tools
 * and any future REST adapter call these methods.
 */
export class HealthService {
  private readonly provider: GarminProvider;
  private readonly cache: MemoryCache;
  readonly timeZone: string;
  private readonly maxRangeDays: number;
  private readonly ttlOverrideSeconds: number | undefined;
  private readonly now: () => Date;

  constructor(options: HealthServiceOptions) {
    this.provider = options.provider;
    this.cache = options.cache;
    this.timeZone = options.timeZone;
    this.maxRangeDays = options.maxRangeDays;
    this.ttlOverrideSeconds = options.ttlOverrideSeconds;
    this.now = options.now ?? (() => new Date());
  }

  supports(metric: Metric): boolean {
    return this.provider.capabilities.has(metric);
  }

  private requireCapability(metric: Metric): void {
    if (!this.supports(metric)) {
      throw new AppError('NOT_SUPPORTED', `The configured provider does not support ${metric}.`);
    }
  }

  private today(): string {
    return localDate(this.now(), this.timeZone);
  }

  private date(date: string | undefined): string {
    return resolveDate(date, { timeZone: this.timeZone, now: this.now() });
  }

  private range(start: string | undefined, end: string | undefined): DateRange {
    return resolveRange(start, end, { timeZone: this.timeZone, maxDays: this.maxRangeDays, now: this.now() });
  }

  private ttlMs(cls: TtlClass, range: DateRange): number {
    if (this.ttlOverrideSeconds !== undefined) return this.ttlOverrideSeconds * 1000;
    const effective = range.endDate < this.today() ? 'historical' : cls;
    return DEFAULT_TTL_SECONDS[effective] * 1000;
  }

  private async load<T>(key: string, ttlMs: number, loader: () => Promise<T>): Promise<Fetched<T>> {
    return this.cache.getOrLoad(`${this.provider.id}:${this.timeZone}:${key}`, ttlMs, async () => ({
      value: await loader(),
      fetchedAt: this.now().toISOString(),
    }));
  }

  private envelope<T>(
    range: DateRange,
    fetchedAt: string,
    data: T,
    extra: Partial<Pick<Envelope<T>, 'missingMetrics' | 'warnings' | 'partial' | 'coverage'>> = {},
  ): Envelope<T> {
    const warnings = [...(extra.warnings ?? [])];
    if (this.provider.synthetic) {
      warnings.unshift('Synthetic data from the mock provider. This is not real health data.');
    }
    return {
      source: this.provider.id,
      synthetic: this.provider.synthetic,
      timezone: this.timeZone,
      period: { startDate: range.startDate, endDate: range.endDate },
      fetchedAt,
      data,
      missingMetrics: extra.missingMetrics ?? [],
      warnings,
      partial: extra.partial ?? false,
      ...(extra.coverage ? { coverage: extra.coverage } : {}),
    };
  }

  private assertSamplesAllowed(includeSamples: boolean | undefined, range: DateRange): void {
    if (includeSamples && daysInRange(range) > 1) {
      throw new AppError(
        'INVALID_INPUT',
        'includeSamples is only supported for a single day. Set startDate equal to endDate.',
      );
    }
  }

  private single<T extends { date: string }>(
    metric: string,
    range: DateRange,
    fetched: Fetched<T[]>,
    fields: readonly string[],
  ): Envelope<T | null> {
    const record = fetched.value.find((r) => r.date === range.startDate) ?? null;
    if (!record) {
      return this.envelope(range, fetched.fetchedAt, null, {
        missingMetrics: [metric],
        warnings: [
          `No ${metric} data found for ${range.startDate}. The device may not have synced yet, or the metric was not recorded.`,
        ],
        partial: true,
        coverage: { requestedDays: 1, daysWithData: 0 },
      });
    }
    return this.envelope(range, fetched.fetchedAt, record, {
      missingMetrics: fieldsMissingEverywhere([record], fields),
      coverage: { requestedDays: 1, daysWithData: 1 },
    });
  }

  private days<T extends { date: string }>(
    range: DateRange,
    fetched: Fetched<T[]>,
    fields: readonly string[],
    statistics: Record<string, Statistic>,
  ): Envelope<DaysData<T>> {
    const requestedDays = daysInRange(range);
    const daysWithData = new Set(fetched.value.map((r) => r.date)).size;
    return this.envelope(
      range,
      fetched.fetchedAt,
      { days: fetched.value, statistics: { derived: true, method: STATS_METHOD, values: statistics } },
      {
        missingMetrics: fieldsMissingEverywhere(fetched.value, fields),
        partial: daysWithData < requestedDays,
        coverage: { requestedDays, daysWithData },
        warnings:
          daysWithData < requestedDays
            ? [`${requestedDays - daysWithData} of ${requestedDays} requested days have no data.`]
            : [],
      },
    );
  }

  async getDailySummary(date?: string): Promise<Envelope<DailySummary | null>> {
    this.requireCapability('dailySummary');
    const d = this.date(date);
    const range = { startDate: d, endDate: d };
    const fetched = await this.load(`daily:${d}`, this.ttlMs('daily', range), async () =>
      validate(z.array(dailySummarySchema), await this.provider.getDailySummaries({ range, timeZone: this.timeZone })),
    );
    const fields = Object.keys(dailySummarySchema.shape).filter((f) => f !== 'date');
    const result = this.single('daily summary', range, fetched, fields);
    if (result.data && result.data.sleepDurationSeconds === null && this.provider.capabilities.has('sleep')) {
      result.warnings.push(
        'Sleep duration is not part of this summary. Call get_sleep for sleep duration, stages and score.',
      );
    }
    return result;
  }

  async getSleep(date?: string): Promise<Envelope<Sleep | null>> {
    this.requireCapability('sleep');
    const d = this.date(date);
    const range = { startDate: d, endDate: d };
    const fetched = await this.load(`sleep:${d}`, this.ttlMs('sleep', range), async () =>
      validate(z.array(sleepSchema), await this.provider.getSleep({ range, timeZone: this.timeZone })),
    );
    const fields = Object.keys(sleepSchema.shape).filter((f) => f !== 'date');
    return this.single('sleep', range, fetched, fields);
  }

  /** Several nights with local bedtime and wake time. Defaults to the 7 nights ending today. */
  async getSleepPatterns(startDate?: string, endDate?: string): Promise<Envelope<DaysData<SleepNight>>> {
    this.requireCapability('sleep');
    const end = this.date(endDate);
    const range = this.range(startDate ?? addDays(end, -(PATTERN_DEFAULT_NIGHTS - 1)), end);
    const fetched = await this.load(
      `sleep-range:${range.startDate}:${range.endDate}`,
      this.ttlMs('sleep', range),
      async () => validate(z.array(sleepSchema), await this.provider.getSleep({ range, timeZone: this.timeZone })),
    );
    const nights: SleepNight[] = fetched.value.map((n) => ({
      ...n,
      bedtimeLocal: localClock(n.startTime, this.timeZone),
      wakeTimeLocal: localClock(n.endTime, this.timeZone),
    }));
    const pick = (f: (n: SleepNight) => number | null) => nights.map(f);
    return this.days(
      range,
      { value: nights, fetchedAt: fetched.fetchedAt },
      ['durationSeconds', 'deepSeconds', 'lightSeconds', 'remSeconds', 'awakeSeconds', 'sleepScore'],
      {
        durationSeconds: stats(
          's',
          pick((n) => n.durationSeconds),
        ),
        sleepScore: stats(
          'score (0-100)',
          pick((n) => n.sleepScore),
        ),
        deepSeconds: stats(
          's',
          pick((n) => n.deepSeconds),
        ),
        lightSeconds: stats(
          's',
          pick((n) => n.lightSeconds),
        ),
        remSeconds: stats(
          's',
          pick((n) => n.remSeconds),
        ),
        awakeSeconds: stats(
          's',
          pick((n) => n.awakeSeconds),
        ),
        bedtimeMinutesFromMidnight: stats(
          'minutes from local midnight (negative = before midnight)',
          pick((n) => minutesFromMidnight(n.bedtimeLocal, true)),
        ),
        wakeTimeMinutesFromMidnight: stats(
          'minutes from local midnight',
          pick((n) => minutesFromMidnight(n.wakeTimeLocal, false)),
        ),
      },
    );
  }

  /**
   * Seven days of activity, recovery and sleep ending on `endDate`, compared
   * with the 28 days before them. Sleep comes from the sleep endpoint when
   * the provider supports it, because some daily summaries carry no sleep.
   */
  async getWeeklySummary(endDate?: string): Promise<Envelope<WeeklySummaryData>> {
    this.requireCapability('dailySummary');
    const end = this.date(endDate);
    const week = { startDate: addDays(end, -(WEEK_DAYS - 1)), endDate: end };
    const baseline = { startDate: addDays(week.startDate, -BASELINE_DAYS), endDate: addDays(week.startDate, -1) };
    const all = { startDate: baseline.startDate, endDate: end };
    const warnings: string[] = [];

    const summariesP = this.load(`daily:${all.startDate}:${all.endDate}`, this.ttlMs('daily', all), async () =>
      validate(
        z.array(dailySummarySchema),
        await this.provider.getDailySummaries({ range: all, timeZone: this.timeZone }),
      ),
    );
    const sleepP: Promise<Fetched<Sleep[]> | null> = this.supports('sleep')
      ? this.load(`sleep-range:${all.startDate}:${all.endDate}`, this.ttlMs('sleep', all), async () =>
          validate(z.array(sleepSchema), await this.provider.getSleep({ range: all, timeZone: this.timeZone })),
        ).catch((error: unknown) => {
          warnings.push(`Sleep could not be loaded (${toAppError(error).code}); sleep values are null.`);
          return null;
        })
      : Promise.resolve(null);
    const [summaries, sleep] = await Promise.all([summariesP, sleepP]);

    const summaryByDate = new Map(summaries.value.map((s) => [s.date, s]));
    const sleepByDate = new Map((sleep?.value ?? []).map((s) => [s.date, s]));
    const toDay = (date: string): WeeklyDay => {
      const s = summaryByDate.get(date);
      const n = sleepByDate.get(date);
      return {
        date,
        steps: s?.steps ?? null,
        distanceMeters: s?.distanceMeters ?? null,
        activeCalories: s?.activeCalories ?? null,
        intensityMinutes: s?.intensityMinutes ?? null,
        restingHeartRateBpm: s?.restingHeartRateBpm ?? null,
        averageStressLevel: s?.averageStressLevel ?? null,
        bodyBatteryHighest: s?.bodyBatteryHighest ?? null,
        bodyBatteryLowest: s?.bodyBatteryLowest ?? null,
        sleepDurationSeconds: n?.durationSeconds ?? s?.sleepDurationSeconds ?? null,
        sleepScore: n?.sleepScore ?? null,
      };
    };
    const hasData = (d: WeeklyDay) => WEEKLY_METRICS.some(([k]) => d[k] !== null);
    const weekDays = eachDate(week).map(toDay).filter(hasData);
    const baselineDays = eachDate(baseline).map(toDay).filter(hasData);

    const statistics: Record<string, Statistic> = {};
    const comparison: Record<string, MetricComparison> = {};
    for (const [key, unit] of WEEKLY_METRICS) {
      const w = stats(
        unit,
        weekDays.map((d) => d[key]),
      );
      const b = stats(
        unit,
        baselineDays.map((d) => d[key]),
      );
      statistics[key] = w;
      const difference = w.mean !== null && b.mean !== null ? round(w.mean - b.mean, 1) : null;
      comparison[key] = {
        unit,
        weekMean: w.mean,
        baselineMean: b.mean,
        difference,
        percentChange: difference !== null && b.mean ? round((difference / b.mean) * 100, 1) : null,
      };
    }

    if (weekDays.length < WEEK_DAYS) warnings.push(`${WEEK_DAYS - weekDays.length} of ${WEEK_DAYS} days have no data.`);
    if (baselineDays.length < BASELINE_DAYS / 2) {
      warnings.push(
        `Only ${baselineDays.length} of ${BASELINE_DAYS} baseline days have data; treat the comparison with care.`,
      );
    }

    return this.envelope(
      week,
      summaries.fetchedAt,
      {
        days: weekDays,
        totals: {
          steps: sum(weekDays.map((d) => d.steps)),
          distanceMeters: sum(weekDays.map((d) => d.distanceMeters)),
          activeCalories: sum(weekDays.map((d) => d.activeCalories)),
          intensityMinutes: sum(weekDays.map((d) => d.intensityMinutes)),
        },
        statistics: { derived: true, method: WEEKLY_METHOD, values: statistics },
        baseline: { period: baseline, daysWithData: baselineDays.length },
        comparison,
      },
      {
        missingMetrics: WEEKLY_METRICS.filter(([k]) => weekDays.every((d) => d[k] === null)).map(([k]) => k),
        warnings,
        partial: weekDays.length < WEEK_DAYS,
        coverage: { requestedDays: WEEK_DAYS, daysWithData: weekDays.length },
      },
    );
  }

  async getBodyBattery(date?: string, includeSamples = false): Promise<Envelope<BodyBattery | null>> {
    this.requireCapability('bodyBattery');
    const d = this.date(date);
    const range = { startDate: d, endDate: d };
    const fetched = await this.load(`bb:${d}:${includeSamples}`, this.ttlMs('current', range), async () =>
      validate(
        z.array(bodyBatterySchema),
        await this.provider.getBodyBattery({ range, timeZone: this.timeZone, includeSamples }),
      ),
    );
    return this.single('body battery', range, fetched, ['charged', 'drained', 'highest', 'lowest']);
  }

  async getHeartRate(
    startDate?: string,
    endDate?: string,
    includeSamples = false,
  ): Promise<Envelope<DaysData<HeartRateDay>>> {
    this.requireCapability('heartRate');
    const range = this.range(startDate, endDate);
    this.assertSamplesAllowed(includeSamples, range);
    const fetched = await this.load(
      `hr:${range.startDate}:${range.endDate}:${includeSamples}`,
      this.ttlMs('current', range),
      async () =>
        validate(
          z.array(heartRateDaySchema),
          await this.provider.getHeartRate({ range, timeZone: this.timeZone, includeSamples }),
        ),
    );
    const days = fetched.value;
    return this.days(range, fetched, ['restingBpm', 'averageBpm', 'minBpm', 'maxBpm'], {
      restingBpm: stats(
        'bpm',
        days.map((d) => d.restingBpm),
      ),
      averageBpm: stats(
        'bpm',
        days.map((d) => d.averageBpm),
      ),
    });
  }

  async getHrv(startDate?: string, endDate?: string): Promise<Envelope<DaysData<HrvNight>>> {
    this.requireCapability('hrv');
    const range = this.range(startDate, endDate);
    const fetched = await this.load(`hrv:${range.startDate}:${range.endDate}`, this.ttlMs('sleep', range), async () =>
      validate(z.array(hrvNightSchema), await this.provider.getHrv({ range, timeZone: this.timeZone })),
    );
    return this.days(
      range,
      fetched,
      ['lastNightAverageMs', 'weeklyAverageMs', 'baselineLowMs', 'baselineHighMs', 'status'],
      {
        lastNightAverageMs: stats(
          'ms',
          fetched.value.map((d) => d.lastNightAverageMs),
        ),
      },
    );
  }

  async getStress(
    startDate?: string,
    endDate?: string,
    includeSamples = false,
  ): Promise<Envelope<DaysData<StressDay>>> {
    this.requireCapability('stress');
    const range = this.range(startDate, endDate);
    this.assertSamplesAllowed(includeSamples, range);
    const fetched = await this.load(
      `stress:${range.startDate}:${range.endDate}:${includeSamples}`,
      this.ttlMs('current', range),
      async () =>
        validate(
          z.array(stressDaySchema),
          await this.provider.getStress({ range, timeZone: this.timeZone, includeSamples }),
        ),
    );
    return this.days(range, fetched, ['averageLevel', 'maxLevel'], {
      averageLevel: stats(
        'stress level (0-100)',
        fetched.value.map((d) => d.averageLevel),
      ),
    });
  }

  async getSteps(
    startDate?: string,
    endDate?: string,
  ): Promise<Envelope<DaysData<StepsDay> & { totalSteps: number | null }>> {
    this.requireCapability('steps');
    const range = this.range(startDate, endDate);
    const fetched = await this.load(`steps:${range.startDate}:${range.endDate}`, this.ttlMs('daily', range), async () =>
      validate(z.array(stepsDaySchema), await this.provider.getSteps({ range, timeZone: this.timeZone })),
    );
    const env = this.days(range, fetched, ['steps', 'distanceMeters', 'goal'], {
      steps: stats(
        'steps',
        fetched.value.map((d) => d.steps),
      ),
      distanceMeters: stats(
        'm',
        fetched.value.map((d) => d.distanceMeters),
      ),
    });
    return { ...env, data: { ...env.data, totalSteps: sum(fetched.value.map((d) => d.steps)) } };
  }

  async getFitnessAge(date?: string): Promise<Envelope<FitnessAgeData | null>> {
    this.requireCapability('fitnessAge');
    const d = this.date(date);
    const range = { startDate: d, endDate: d };
    const fetched = await this.load(`fitness-age:${d}`, this.ttlMs('sleep', range), async () =>
      validate(fitnessAgeSchema.nullable(), await this.provider.getFitnessAge(d)),
    );
    const fa = fetched.value;
    if (!fa || fa.fitnessAge === null) {
      return this.envelope(range, fetched.fetchedAt, null, {
        missingMetrics: ['fitnessAge'],
        warnings: [
          fa?.invalidReason
            ? `Garmin has no fitness age for this account (${fa.invalidReason}).`
            : `No fitness age found on or before ${d}. Garmin needs age, resting heart rate and intensity minutes to calculate it.`,
        ],
        partial: true,
      });
    }
    const diff = (a: number | null, b: number | null) => (a !== null && b !== null ? round(a - b, 1) : null);
    const stale = fa.components.filter((c) => c.stale).map((c) => c.key);
    return this.envelope(
      range,
      fetched.fetchedAt,
      {
        ...fa,
        derived: {
          derived: true,
          method:
            'Calculated by this server: fitnessAge minus previousFitnessAge, and fitnessAge minus chronologicalAge (negative = younger).',
          changeSincePrevious: diff(fa.fitnessAge, fa.previousFitnessAge),
          yearsVersusActualAge: diff(fa.fitnessAge, fa.chronologicalAge),
        },
      },
      {
        missingMetrics: (['chronologicalAge', 'achievableFitnessAge', 'previousFitnessAge'] as const).filter(
          (k) => fa[k] === null,
        ),
        warnings:
          stale.length > 0
            ? [`Some inputs are stale and may not reflect your current state: ${stale.join(', ')}.`]
            : [],
      },
    );
  }

  /** VO2 max estimates. Garmin updates them only after qualifying activities, so the default range is 30 days. */
  async getVo2Max(
    startDate?: string,
    endDate?: string,
  ): Promise<Envelope<DaysData<Vo2MaxDay> & { latest: Vo2MaxDay | null }>> {
    this.requireCapability('vo2Max');
    const end = this.date(endDate);
    const range = this.range(startDate ?? addDays(end, -(Math.min(VO2_DEFAULT_DAYS, this.maxRangeDays) - 1)), end);
    const fetched = await this.load(`vo2:${range.startDate}:${range.endDate}`, this.ttlMs('daily', range), async () =>
      validate(z.array(vo2MaxDaySchema), await this.provider.getVo2Max({ range, timeZone: this.timeZone })),
    );
    const env = this.days(range, fetched, ['generic', 'cycling'], {
      generic: stats(
        'ml/kg/min',
        fetched.value.map((d) => d.generic),
      ),
      cycling: stats(
        'ml/kg/min',
        fetched.value.map((d) => d.cycling),
      ),
    });
    // Days without a new estimate are normal for VO2 max, so they do not make the result partial.
    return {
      ...env,
      partial: false,
      warnings: env.warnings.filter((w) => !w.includes('requested days have no data')),
      data: { ...env.data, latest: fetched.value.at(-1) ?? null },
    };
  }

  async getWeight(
    startDate?: string,
    endDate?: string,
  ): Promise<Envelope<{ measurements: WeightMeasurement[]; statistics: DerivedStatistics }>> {
    this.requireCapability('weight');
    const range = this.range(startDate, endDate);
    const fetched = await this.load(
      `weight:${range.startDate}:${range.endDate}`,
      this.ttlMs('daily', range),
      async () =>
        validate(z.array(weightMeasurementSchema), await this.provider.getWeight({ range, timeZone: this.timeZone })),
    );
    const m = fetched.value;
    return this.envelope(
      range,
      fetched.fetchedAt,
      {
        measurements: m,
        statistics: {
          derived: true,
          method: 'Calculated by this server over the returned measurements.',
          values: {
            weightKg: stats(
              'kg',
              m.map((x) => x.weightKg),
            ),
          },
        },
      },
      {
        missingMetrics:
          m.length === 0 ? ['weight'] : fieldsMissingEverywhere(m, ['bmi', 'bodyFatPercent', 'timestamp']),
        warnings: m.length === 0 ? ['No weight measurements recorded in this period.'] : [],
      },
    );
  }

  async getActivities(input: {
    startDate: string;
    endDate: string;
    activityType?: string | undefined;
    cursor?: string | undefined;
    limit?: number | undefined;
  }): Promise<Envelope<ActivitiesData>> {
    this.requireCapability('activities');
    const range = this.range(input.startDate, input.endDate);
    const limit = input.limit ?? ACTIVITY_LIMIT_DEFAULT;
    if (!Number.isInteger(limit) || limit < 1 || limit > ACTIVITY_LIMIT_MAX) {
      throw new AppError('INVALID_INPUT', `limit must be an integer between 1 and ${ACTIVITY_LIMIT_MAX}.`);
    }
    const activityType = input.activityType ? normalizeActivityType(input.activityType) : undefined;
    const queryKey = `${range.startDate}:${range.endDate}:${activityType ?? '*'}:${limit}`;
    const offset = input.cursor ? decodeCursor(input.cursor, queryKey) : 0;
    const fetched = await this.load(`acts:${queryKey}:${offset}`, this.ttlMs('daily', range), async () => {
      const page = await this.provider.listActivities({
        range,
        timeZone: this.timeZone,
        ...(activityType ? { activityType } : {}),
        offset,
        limit,
      });
      return { ...page, items: validate(z.array(activitySchema), page.items) };
    });
    const page = fetched.value;
    return this.envelope(
      range,
      fetched.fetchedAt,
      {
        activities: page.items,
        pagination: {
          offset,
          limit,
          returned: page.items.length,
          total: page.total,
          hasMore: page.hasMore,
          nextCursor: page.hasMore ? encodeCursor(offset + page.items.length, queryKey) : null,
        },
      },
      {
        warnings: page.hasMore ? ['More activities are available. Call again with nextCursor to continue.'] : [],
      },
    );
  }

  async getActivityDetails(activityId: string): Promise<Envelope<ActivityDetails>> {
    this.requireCapability('activityDetails');
    if (!ACTIVITY_ID.test(activityId)) {
      throw new AppError('INVALID_INPUT', 'activityId must be 1-64 characters of letters, digits, "-" or "_".');
    }
    const fetched = await this.load(`act:${activityId}`, DEFAULT_TTL_SECONDS.historical * 1000, async () => {
      const details = await this.provider.getActivityDetails(activityId);
      return details === null ? null : validate(activityDetailsSchema, details);
    });
    const details = fetched.value;
    if (!details) throw new AppError('NOT_FOUND', 'No activity with that id exists for the configured account.');
    const date = localDate(new Date(details.startTime), this.timeZone);
    const missing = fieldsMissingEverywhere([details], Object.keys(activityDetailsSchema.shape));
    return this.envelope({ startDate: date, endDate: date }, fetched.fetchedAt, details, { missingMetrics: missing });
  }
}
