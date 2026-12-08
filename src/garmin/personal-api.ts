import { decodeJwt } from 'jose';
import { z } from 'zod';
import { addDays, daysInRange, type DateRange } from '../utils/dates.js';
import { AppError } from '../utils/errors.js';
import { silentLogger, type Logger } from '../utils/logging.js';
import { HttpClient, RefreshingToken, type AccessToken, type HttpClientOptions } from './client.js';
import type { ActivityPage, DayQuery, GarminProvider } from './provider.js';
import type {
  ActivityDetails,
  BodyBattery,
  DailySummary,
  HeartRateDay,
  HrvNight,
  Metric,
  Sleep,
  StepsDay,
  StressDay,
  WeightMeasurement,
} from './types.js';

/** Hosts listed in the official Garmin Connect Personal API OpenAPI document. */
export const PERSONAL_API_BASE_URLS = {
  global: 'https://personal.connectapi.garmin.com',
  cn: 'https://personal.connectapi.garmin.cn',
} as const;
export type PersonalApiRegion = keyof typeof PERSONAL_API_BASE_URLS;

/** Exchanges the personal API key for a short-lived bearer token (documented on the Personal API page). */
export const TOKEN_PATH = '/personalapitoken-service/personal-api/personal-api-key/token';
export const DAILY_SUMMARIES_PATH = '/usersummary-service/v2/dailysummaries';

/** Upstream limit for one daily summaries request ("up to a maximum of 1 year"). */
const DAILY_SUMMARIES_MAX_DAYS = 365;
/** Tokens last about 24 hours; renew well before expiry. */
const TOKEN_RENEW_SKEW_MS = 60 * 60_000;
/** Used only if a token carries no readable `exp` claim. */
const FALLBACK_TOKEN_LIFETIME_MS = 12 * 60 * 60_000;

// Tolerant upstream schemas: every field optional and nullable, unknown fields ignored.
const int = z.number().nullish();
const movementValue = z.object({ value: int, distanceInMeters: int }).partial().nullish();
const upstreamDailySummary = z.object({
  calendarDate: z.string(),
  movement: z.object({ steps: movementValue }).partial().nullish(),
  calories: z.object({ burnedActive: int, burnedTotal: int }).partial().nullish(),
  heartRate: z.object({ minValue: int, maxValue: int, restingValue: int }).partial().nullish(),
  intensityMinutes: z.object({ moderate: int, vigorous: int }).partial().nullish(),
  stress: z.object({ avgLevel: int }).partial().nullish(),
  bodyBattery: z.object({ minValue: int, maxValue: int }).partial().nullish(),
});
const upstreamDailySummaries = z.object({ data: z.array(z.unknown()).nullish() });
type UpstreamDailySummary = z.infer<typeof upstreamDailySummary>;

/** Garmin uses negative sentinels (e.g. -1, -2) for "not enough data" on gauge-style values. */
function gauge(value: number | null | undefined): number | null {
  return value === null || value === undefined || value < 0 ? null : value;
}

function value(v: number | null | undefined): number | null {
  return v ?? null;
}

/** Maps one upstream UserDailySummaryV2DTO to the domain model. Exported for tests. */
export function mapDailySummary(raw: UpstreamDailySummary): DailySummary {
  const moderate = raw.intensityMinutes?.moderate;
  const vigorous = raw.intensityMinutes?.vigorous;
  return {
    date: raw.calendarDate,
    steps: value(raw.movement?.steps?.value),
    distanceMeters: value(raw.movement?.steps?.distanceInMeters),
    activeCalories: value(raw.calories?.burnedActive),
    totalCalories: value(raw.calories?.burnedTotal),
    restingHeartRateBpm: gauge(raw.heartRate?.restingValue),
    minHeartRateBpm: gauge(raw.heartRate?.minValue),
    maxHeartRateBpm: gauge(raw.heartRate?.maxValue),
    averageStressLevel: gauge(raw.stress?.avgLevel),
    bodyBatteryHighest: gauge(raw.bodyBattery?.maxValue),
    bodyBatteryLowest: gauge(raw.bodyBattery?.minValue),
    // The v2 daily summary carries no sleep data.
    sleepDurationSeconds: null,
    // Actual minutes (moderate + vigorous), not Garmin's goal credit where vigorous counts double.
    intensityMinutes:
      (moderate === null || moderate === undefined) && (vigorous === null || vigorous === undefined)
        ? null
        : (moderate ?? 0) + (vigorous ?? 0),
  };
}

function hasAnyValue(summary: DailySummary): boolean {
  return Object.entries(summary).some(([k, v]) => k !== 'date' && v !== null);
}

/** Splits a range into consecutive chunks of at most `maxDays` days. */
export function chunkRange(range: DateRange, maxDays: number): DateRange[] {
  const out: DateRange[] = [];
  let start = range.startDate;
  let remaining = daysInRange(range);
  while (remaining > 0) {
    const size = Math.min(maxDays, remaining);
    const endDate = addDays(start, size - 1);
    out.push({ startDate: start, endDate });
    start = addDays(endDate, 1);
    remaining -= size;
  }
  return out;
}

const JWT_SHAPE = /^[\w-]+\.[\w-]+\.[\w-]*$/;

/** Parses the token endpoint body (plain-text JWT) into a value and expiry. */
export function parseTokenResponse(body: string, now: number = Date.now()): AccessToken {
  let token = body.trim();
  // Tolerate a JSON-encoded string body.
  if (token.startsWith('"')) {
    try {
      const parsed: unknown = JSON.parse(token);
      if (typeof parsed === 'string') token = parsed.trim();
    } catch {
      // fall through to the shape check
    }
  }
  if (!JWT_SHAPE.test(token)) {
    throw new AppError('UPSTREAM_INVALID_RESPONSE', 'Garmin token endpoint returned an unexpected response.');
  }
  let expiresAt = now + FALLBACK_TOKEN_LIFETIME_MS;
  try {
    const { exp } = decodeJwt(token);
    if (typeof exp === 'number') expiresAt = exp * 1000;
  } catch {
    // Opaque to us; keep the conservative fallback lifetime.
  }
  return { value: token, expiresAt };
}

export interface PersonalApiProviderOptions {
  apiKey: string;
  region?: PersonalApiRegion;
  logger?: Logger | undefined;
  /** Overrides for tests (fetch, sleep, retry tuning). Never used to change hosts. */
  http?: Pick<HttpClientOptions, 'fetch' | 'sleep' | 'random' | 'timeoutMs' | 'maxRetries' | 'baseDelayMs'>;
  now?: () => number;
}

/**
 * Garmin Connect Personal API adapter (pull-only, one account).
 *
 * Only endpoints confirmed in the official OpenAPI document are used. Metrics
 * not yet mapped are absent from `capabilities`, so their tools are not
 * registered.
 */
export class PersonalApiProvider implements GarminProvider {
  readonly id = 'garmin';
  readonly synthetic = false;
  readonly capabilities: ReadonlySet<Metric> = new Set<Metric>(['dailySummary']);

  private readonly api: HttpClient;
  private readonly token: RefreshingToken;
  private readonly logger: Logger;

  constructor(options: PersonalApiProviderOptions) {
    if (!options.apiKey) throw new AppError('CONFIG', 'A Garmin API key is required.');
    const baseUrl = PERSONAL_API_BASE_URLS[options.region ?? 'global'];
    this.logger = options.logger ?? silentLogger;
    const apiKey = options.apiKey;

    const tokenClient = new HttpClient({
      ...options.http,
      baseUrl,
      logger: this.logger,
      getAuthorization: () => Promise.resolve(`ApiKey ${apiKey}`),
    });
    this.token = new RefreshingToken(
      async () => {
        this.logger.debug('exchanging Garmin API key for an access token');
        return parseTokenResponse(await tokenClient.postText(TOKEN_PATH), (options.now ?? Date.now)());
      },
      TOKEN_RENEW_SKEW_MS,
      options.now,
    );

    this.api = new HttpClient({
      ...options.http,
      baseUrl,
      logger: this.logger,
      getAuthorization: async () => `Bearer ${await this.token.get()}`,
      onUnauthorized: async () => {
        this.token.invalidate();
        await this.token.forceRefresh();
      },
    });
  }

  async getDailySummaries(query: DayQuery): Promise<DailySummary[]> {
    const out: DailySummary[] = [];
    for (const chunk of chunkRange(query.range, DAILY_SUMMARIES_MAX_DAYS)) {
      const body = await this.api.getJson(
        DAILY_SUMMARIES_PATH,
        { startDate: chunk.startDate, endDate: chunk.endDate },
        query.signal ? { signal: query.signal } : {},
      );
      const doc = upstreamDailySummaries.safeParse(body);
      if (!doc.success) {
        throw new AppError('UPSTREAM_INVALID_RESPONSE', 'Garmin returned an unexpected daily summary format.');
      }
      for (const item of doc.data.data ?? []) {
        const parsed = upstreamDailySummary.safeParse(item);
        if (!parsed.success) {
          this.logger.warn('skipping malformed daily summary entry');
          continue;
        }
        const summary = mapDailySummary(parsed.data);
        if (summary.date < chunk.startDate || summary.date > chunk.endDate) continue;
        if (hasAnyValue(summary)) out.push(summary);
      }
    }
    return out.sort((a, b) => a.date.localeCompare(b.date));
  }

  private unsupported(metric: Metric): Promise<never> {
    return Promise.reject(new AppError('NOT_SUPPORTED', `The Garmin provider does not support ${metric} yet.`));
  }

  getSleep(): Promise<Sleep[]> {
    return this.unsupported('sleep');
  }
  getBodyBattery(): Promise<BodyBattery[]> {
    return this.unsupported('bodyBattery');
  }
  getHeartRate(): Promise<HeartRateDay[]> {
    return this.unsupported('heartRate');
  }
  getHrv(): Promise<HrvNight[]> {
    return this.unsupported('hrv');
  }
  getStress(): Promise<StressDay[]> {
    return this.unsupported('stress');
  }
  getSteps(): Promise<StepsDay[]> {
    return this.unsupported('steps');
  }
  getWeight(): Promise<WeightMeasurement[]> {
    return this.unsupported('weight');
  }
  listActivities(): Promise<ActivityPage> {
    return this.unsupported('activities');
  }
  getActivityDetails(): Promise<ActivityDetails | null> {
    return this.unsupported('activityDetails');
  }
}
