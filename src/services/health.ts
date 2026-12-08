import { z } from 'zod';
import type { MemoryCache } from '../cache/memory.js';
import type { GarminProvider } from '../garmin/provider.js';
import {
  activityDetailsSchema,
  activitySchema,
  bodyBatterySchema,
  dailySummarySchema,
  heartRateDaySchema,
  hrvNightSchema,
  normalizeActivityType,
  sleepSchema,
  stepsDaySchema,
  stressDaySchema,
  weightMeasurementSchema,
  type Activity,
  type ActivityDetails,
  type BodyBattery,
  type DailySummary,
  type HeartRateDay,
  type HrvNight,
  type Metric,
  type Sleep,
  type StepsDay,
  type StressDay,
  type WeightMeasurement,
} from '../garmin/types.js';
import { daysInRange, localDate, resolveDate, resolveRange, type DateRange } from '../utils/dates.js';
import { AppError } from '../utils/errors.js';
import { summarize, sum, type SummaryStatistics } from '../utils/statistics.js';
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
