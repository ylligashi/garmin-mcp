import { decodeJwt } from 'jose';
import { z } from 'zod';
import { addDays, daysInRange, eachDate, type DateRange } from '../utils/dates.js';
import { AppError } from '../utils/errors.js';
import { silentLogger, type Logger } from '../utils/logging.js';
import { HttpClient, RefreshingToken, type AccessToken, type HttpClientOptions } from './client.js';
import {
  gauge,
  hasValues,
  mapActivity,
  mapActivityDetails,
  mapBodyBattery,
  mapFitnessAge,
  mapHeartRate,
  mapHeartRateZones,
  mapHrv,
  mapHydration,
  mapMenstrualCycle,
  mapNutrition,
  mapSleep,
  mapSpo2,
  mapSteps,
  mapStress,
  mapUserSettings,
  mapVo2Max,
  mapWeight,
  mapWeightGoal,
  mapWellnessActivity,
  toIsoInstant,
  upstreamActivity,
  upstreamActivityDetails,
  upstreamBodyBattery,
  upstreamFitnessAge,
  upstreamHeartRate,
  upstreamHeartRateZones,
  upstreamHrvDocument,
  upstreamHrvSummary,
  upstreamHydration,
  upstreamMaxMet,
  upstreamMenstrualCycle,
  upstreamNutrition,
  upstreamSleep,
  upstreamSpo2,
  upstreamSteps,
  upstreamStress,
  upstreamUserSettings,
  upstreamWeight,
  upstreamWeightGoal,
  upstreamWellnessActivity,
  value,
} from './personal-api-mapping.js';
import type { ActivityPage, ActivityQuery, DayQuery, GarminProvider } from './provider.js';
import type {
  ActivityDetails,
  BodyBattery,
  DailySummary,
  FitnessAge,
  HeartRateDay,
  HeartRateZoneSet,
  HrvNight,
  HydrationDay,
  MenstrualCycle,
  Metric,
  NutritionDay,
  Sleep,
  Spo2Day,
  StepsDay,
  StressDay,
  UserSettings,
  Vo2MaxDay,
  WeightGoal,
  WeightMeasurement,
  WellnessActivity,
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
export const SLEEP_PATH = '/sleep-service/sleep/dailySleepSummariesByDate';
export const BODY_BATTERY_PATH = '/wellness-service/wellness/bodyBattery/reports/daily';
export const HEART_RATE_PATH = '/wellness-service/wellness/dailyHeartRate';
export const HRV_PATH = '/hrv-service/hrv/daily';
export const STRESS_PATH = '/usersummary-service/stats/stress/daily';
export const STEPS_PATH = '/usersummary-service/stats/steps/daily';
export const WEIGHT_PATH = '/weight-service/weight/all';
export const ACTIVITIES_PATH = '/activitylist-service/activities/search/activities';
export const ACTIVITY_PATH = '/activity-service/activity';
export const FITNESS_AGE_PATH = '/fitnessage-service/fitnessage/v2';
export const VO2_MAX_PATH = '/metrics-service/metrics/maxmet/daily';
export const HEART_RATE_ZONES_PATH = '/biometric-service/heartRateZones/v2';
export const SPO2_PATH = '/wellness-service/wellness/daily/spo2acclimation';
export const HYDRATION_PATH = '/usersummary-service/stats/hydration/daily';
export const NUTRITION_PATH = '/nutrition-service/food/logs';
export const MENSTRUAL_CYCLE_PATH = '/periodichealth-service/menstrualcycle/summary';
export const WELLNESS_ACTIVITY_PATH = '/wellnessactivity-service/activity/summary/range';
export const WEIGHT_GOAL_PATH = '/goal-service/goal/user/effective/weightgoal';
export const USER_SETTINGS_PATH = '/userprofile-service/userprofile/settings';

// Per-request range limits stated in the OpenAPI document.
const DAILY_SUMMARIES_MAX_DAYS = 365;
const SLEEP_MAX_DAYS = 31;
const BODY_BATTERY_MAX_DAYS = 31;
const STRESS_MAX_DAYS = 28;
const STEPS_MAX_DAYS = 28;
const WEIGHT_MAX_DAYS = 364;
/** Not stated for HRV; kept small to be safe. */
const HRV_MAX_DAYS = 28;
/** Not stated for VO2 max; kept small to be safe. */
const VO2_MAX_MAX_DAYS = 28;
/** Not stated for hydration; kept small to be safe. */
const HYDRATION_MAX_DAYS = 28;
/** Not stated for wellness activities; kept small to be safe. */
const WELLNESS_ACTIVITY_MAX_DAYS = 28;
/** Heart rate is one request per day; limit parallel requests. */
const HEART_RATE_CONCURRENCY = 4;
/** Tokens last about 24 hours; renew well before expiry. */
const TOKEN_RENEW_SKEW_MS = 60 * 60_000;
/** Used only if a token carries no readable `exp` claim. */
const FALLBACK_TOKEN_LIFETIME_MS = 12 * 60 * 60_000;

// Tolerant upstream schemas: every field optional and nullable, unknown fields ignored.
// The other metrics live in personal-api-mapping.ts.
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

/** Runs `fn` over `items` with at most `limit` in flight, preserving order. */
async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i] as T);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

/** Bare JSON arrays; an empty body (null) means no data. Anything else is an unexpected shape. */
function isPlainObject(body: unknown): body is Record<string, unknown> {
  return typeof body === 'object' && body !== null && !Array.isArray(body);
}

function arrayItems(body: unknown): unknown[] | undefined {
  if (body === null) return [];
  return Array.isArray(body) ? body : undefined;
}

interface RangeSpec<S extends z.ZodType, D extends { date: string }> {
  /** Human-readable name used in errors and logs. */
  label: string;
  maxDays: number;
  request: (chunk: DateRange) => { path: string; query?: Record<string, string> };
  items: (body: unknown) => unknown[] | undefined;
  schema: S;
  map: (raw: z.infer<S>) => D | null;
}

const segment = (s: string): string => encodeURIComponent(s);

/**
 * Garmin Connect Personal API adapter (pull-only, one account).
 *
 * Only endpoints confirmed in the official OpenAPI document are used. See
 * docs/garmin-api.md for the endpoint and field mapping of each metric.
 */
export class PersonalApiProvider implements GarminProvider {
  readonly id = 'garmin';
  readonly synthetic = false;
  readonly capabilities: ReadonlySet<Metric> = new Set<Metric>([
    'dailySummary',
    'sleep',
    'bodyBattery',
    'heartRate',
    'hrv',
    'stress',
    'steps',
    'weight',
    'activities',
    'activityDetails',
    'fitnessAge',
    'vo2Max',
    'heartRateZones',
    'spo2',
    'hydration',
    'nutrition',
    'menstrualCycle',
    'wellnessActivities',
    'weightGoal',
    'userSettings',
  ]);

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

  /** Fetches a date range in upstream-sized chunks and maps every valid entry inside the range. */
  private async collect<S extends z.ZodType, D extends { date: string }>(
    query: DayQuery,
    spec: RangeSpec<S, D>,
  ): Promise<D[]> {
    const out: D[] = [];
    for (const chunk of chunkRange(query.range, spec.maxDays)) {
      const req = spec.request(chunk);
      const body = await this.api.getJson(req.path, req.query, query.signal ? { signal: query.signal } : {});
      const items = spec.items(body);
      if (items === undefined) {
        throw new AppError('UPSTREAM_INVALID_RESPONSE', `Garmin returned an unexpected ${spec.label} format.`);
      }
      for (const item of items) {
        const parsed = spec.schema.safeParse(item);
        if (!parsed.success) {
          this.logger.warn(`skipping malformed ${spec.label} entry`);
          continue;
        }
        const mapped = spec.map(parsed.data);
        if (!mapped || mapped.date < chunk.startDate || mapped.date > chunk.endDate) continue;
        if (hasValues(mapped)) out.push(mapped);
      }
    }
    return out.toSorted((a, b) => a.date.localeCompare(b.date));
  }

  getDailySummaries(query: DayQuery): Promise<DailySummary[]> {
    return this.collect(query, {
      label: 'daily summary',
      maxDays: DAILY_SUMMARIES_MAX_DAYS,
      request: (c) => ({ path: DAILY_SUMMARIES_PATH, query: { startDate: c.startDate, endDate: c.endDate } }),
      items: (body) => {
        const doc = upstreamDailySummaries.safeParse(body);
        return doc.success ? (doc.data.data ?? []) : undefined;
      },
      schema: upstreamDailySummary,
      map: mapDailySummary,
    });
  }

  getSleep(query: DayQuery): Promise<Sleep[]> {
    return this.collect(query, {
      label: 'sleep',
      maxDays: SLEEP_MAX_DAYS,
      request: (c) => ({ path: SLEEP_PATH, query: { startDate: c.startDate, endDate: c.endDate } }),
      items: arrayItems,
      schema: upstreamSleep,
      map: mapSleep,
    });
  }

  getBodyBattery(query: DayQuery): Promise<BodyBattery[]> {
    const includeSamples = query.includeSamples === true && daysInRange(query.range) === 1;
    return this.collect(query, {
      label: 'Body Battery',
      maxDays: BODY_BATTERY_MAX_DAYS,
      request: (c) => ({ path: BODY_BATTERY_PATH, query: { startDate: c.startDate, endDate: c.endDate } }),
      items: arrayItems,
      schema: upstreamBodyBattery,
      map: (raw) => mapBodyBattery(raw, includeSamples),
    });
  }

  async getHeartRate(query: DayQuery): Promise<HeartRateDay[]> {
    const includeSamples = query.includeSamples === true && daysInRange(query.range) === 1;
    const init = query.signal ? { signal: query.signal } : {};
    const days = await mapLimit(eachDate(query.range), HEART_RATE_CONCURRENCY, async (date) => {
      const body = await this.api.getJson(HEART_RATE_PATH, { date }, init);
      if (body === null) return null;
      const parsed = upstreamHeartRate.safeParse(body);
      if (!parsed.success) {
        throw new AppError('UPSTREAM_INVALID_RESPONSE', 'Garmin returned an unexpected heart rate format.');
      }
      const day = mapHeartRate(date, parsed.data, includeSamples);
      return hasValues(day) ? day : null;
    });
    return days.filter((d): d is HeartRateDay => d !== null);
  }

  getHrv(query: DayQuery): Promise<HrvNight[]> {
    return this.collect(query, {
      label: 'HRV',
      maxDays: HRV_MAX_DAYS,
      request: (c) => ({ path: `${HRV_PATH}/${segment(c.startDate)}/${segment(c.endDate)}` }),
      items: (body) => {
        const doc = upstreamHrvDocument.safeParse(body);
        return doc.success ? (doc.data?.hrvSummaries ?? []) : undefined;
      },
      schema: upstreamHrvSummary,
      map: mapHrv,
    });
  }

  getStress(query: DayQuery): Promise<StressDay[]> {
    return this.collect(query, {
      label: 'stress',
      maxDays: STRESS_MAX_DAYS,
      request: (c) => ({ path: `${STRESS_PATH}/${segment(c.startDate)}/${segment(c.endDate)}` }),
      items: arrayItems,
      schema: upstreamStress,
      map: mapStress,
    });
  }

  getSteps(query: DayQuery): Promise<StepsDay[]> {
    return this.collect(query, {
      label: 'steps',
      maxDays: STEPS_MAX_DAYS,
      request: (c) => ({ path: `${STEPS_PATH}/${segment(c.startDate)}/${segment(c.endDate)}` }),
      items: arrayItems,
      schema: upstreamSteps,
      map: mapSteps,
    });
  }

  async getWeight(query: DayQuery): Promise<WeightMeasurement[]> {
    const measurements = await this.collect(query, {
      label: 'weight',
      maxDays: WEIGHT_MAX_DAYS,
      request: (c) => ({ path: `${WEIGHT_PATH}/${segment(c.startDate)}/${segment(c.endDate)}` }),
      items: arrayItems,
      schema: upstreamWeight,
      map: mapWeight,
    });
    return measurements.toSorted(
      (a, b) => a.date.localeCompare(b.date) || (a.timestamp ?? '').localeCompare(b.timestamp ?? ''),
    );
  }

  async listActivities(query: ActivityQuery): Promise<ActivityPage> {
    // Ask for one extra item to learn whether another page exists; the API returns no total.
    const body = await this.api.getJson(
      ACTIVITIES_PATH,
      {
        start: query.offset,
        limit: query.limit + 1,
        startDate: query.range.startDate,
        endDate: query.range.endDate,
        activityType: query.activityType,
      },
      query.signal ? { signal: query.signal } : {},
    );
    const items = arrayItems(body);
    if (items === undefined) {
      throw new AppError('UPSTREAM_INVALID_RESPONSE', 'Garmin returned an unexpected activity list format.');
    }
    const activities = [];
    for (const item of items) {
      const parsed = upstreamActivity.safeParse(item);
      const activity = parsed.success ? mapActivity(parsed.data) : null;
      if (activity) activities.push(activity);
      else this.logger.warn('skipping malformed activity entry');
    }
    return {
      items: activities.slice(0, query.limit),
      total: null,
      hasMore: items.length > query.limit,
    };
  }

  async getActivityDetails(
    activityId: string,
    options: { signal?: AbortSignal } = {},
  ): Promise<ActivityDetails | null> {
    // Garmin activity ids are numeric; anything else cannot exist upstream.
    if (!/^\d{1,20}$/.test(activityId)) return null;
    let body: unknown;
    try {
      body = await this.api.getJson(`${ACTIVITY_PATH}/${segment(activityId)}`, undefined, options);
    } catch (error) {
      if (error instanceof AppError && error.code === 'NOT_FOUND') return null;
      throw error;
    }
    if (body === null) return null;
    const parsed = upstreamActivityDetails.safeParse(body);
    const details = parsed.success ? mapActivityDetails(parsed.data) : null;
    if (!details) {
      throw new AppError('UPSTREAM_INVALID_RESPONSE', 'Garmin returned an unexpected activity format.');
    }
    return details;
  }

  async getFitnessAge(date: string, options: { signal?: AbortSignal } = {}): Promise<FitnessAge | null> {
    const body = await this.api.getJson(`${FITNESS_AGE_PATH}/${segment(date)}`, undefined, options);
    // The OpenAPI document says this is an array, but the same path on Garmin Connect returns a single
    // object, so accept both.
    const items = isPlainObject(body) ? [body] : arrayItems(body);
    if (items === undefined) {
      throw new AppError('UPSTREAM_INVALID_RESPONSE', 'Garmin returned an unexpected fitness age format.');
    }
    // The endpoint returns the latest calculation as of the date; prefer the most recently updated entry.
    const parsed = items
      .map((item) => upstreamFitnessAge.safeParse(item))
      .filter((r) => r.success)
      .map((r) => r.data)
      .toSorted((a, b) => (toIsoInstant(b.lastUpdated) ?? '').localeCompare(toIsoInstant(a.lastUpdated) ?? ''));
    const latest = parsed[0];
    return latest ? mapFitnessAge(date, latest) : null;
  }

  getVo2Max(query: DayQuery): Promise<Vo2MaxDay[]> {
    return this.collect(query, {
      label: 'VO2 max',
      maxDays: VO2_MAX_MAX_DAYS,
      request: (c) => ({ path: `${VO2_MAX_PATH}/${segment(c.startDate)}/${segment(c.endDate)}` }),
      items: arrayItems,
      schema: upstreamMaxMet,
      map: mapVo2Max,
    });
  }

  /** Fetches one document; a 404 or an empty body means no data. */
  private async getDocument(path: string, options: { signal?: AbortSignal }): Promise<unknown> {
    try {
      return await this.api.getJson(path, undefined, options);
    } catch (error) {
      if (error instanceof AppError && error.code === 'NOT_FOUND') return null;
      throw error;
    }
  }

  /** Parses a single-object document. A one-item array is accepted too, as some endpoints wrap it. */
  private single<S extends z.ZodType>(body: unknown, schema: S, label: string): z.infer<S> | null {
    const item: unknown = Array.isArray(body) ? (body[0] ?? null) : body;
    if (item === null || item === undefined) return null;
    const parsed = isPlainObject(item) ? schema.safeParse(item) : undefined;
    if (!parsed?.success) {
      throw new AppError('UPSTREAM_INVALID_RESPONSE', `Garmin returned an unexpected ${label} format.`);
    }
    return parsed.data;
  }

  async getHeartRateZones(options: { signal?: AbortSignal } = {}): Promise<HeartRateZoneSet[]> {
    const body = await this.getDocument(HEART_RATE_ZONES_PATH, options);
    // Documented as an array (one entry per sport); accept a single object as well.
    const items = isPlainObject(body) ? [body] : arrayItems(body);
    if (items === undefined) {
      throw new AppError('UPSTREAM_INVALID_RESPONSE', 'Garmin returned an unexpected heart rate zones format.');
    }
    const sets: HeartRateZoneSet[] = [];
    for (const item of items) {
      const parsed = upstreamHeartRateZones.safeParse(item);
      const set = parsed.success ? mapHeartRateZones(parsed.data) : null;
      if (set) sets.push(set);
    }
    const rank = (s: HeartRateZoneSet) => (s.sport === 'default' ? 0 : 1);
    return sets.toSorted((a, b) => rank(a) - rank(b) || a.sport.localeCompare(b.sport));
  }

  async getSpo2(date: string, options: { signal?: AbortSignal } = {}): Promise<Spo2Day | null> {
    const body = await this.getDocument(`${SPO2_PATH}/${segment(date)}`, options);
    const raw = this.single(body, upstreamSpo2, 'SpO2');
    return raw ? mapSpo2(date, raw) : null;
  }

  getHydration(query: DayQuery): Promise<HydrationDay[]> {
    return this.collect(query, {
      label: 'hydration',
      maxDays: HYDRATION_MAX_DAYS,
      request: (c) => ({ path: `${HYDRATION_PATH}/${segment(c.startDate)}/${segment(c.endDate)}` }),
      items: arrayItems,
      schema: upstreamHydration,
      map: mapHydration,
    });
  }

  async getNutrition(date: string, options: { signal?: AbortSignal } = {}): Promise<NutritionDay | null> {
    const body = await this.getDocument(`${NUTRITION_PATH}/${segment(date)}`, options);
    const raw = this.single(body, upstreamNutrition, 'nutrition log');
    return raw ? mapNutrition(date, raw) : null;
  }

  async getMenstrualCycle(date: string, options: { signal?: AbortSignal } = {}): Promise<MenstrualCycle | null> {
    const body = await this.getDocument(`${MENSTRUAL_CYCLE_PATH}/${segment(date)}`, options);
    const raw = this.single(body, upstreamMenstrualCycle, 'menstrual cycle');
    return raw ? mapMenstrualCycle(date, raw) : null;
  }

  async getWellnessActivities(query: DayQuery): Promise<WellnessActivity[]> {
    const activities = await this.collect(query, {
      label: 'wellness activity',
      maxDays: WELLNESS_ACTIVITY_MAX_DAYS,
      request: (c) => ({ path: `${WELLNESS_ACTIVITY_PATH}/${segment(c.startDate)}/${segment(c.endDate)}` }),
      items: (body) => (isPlainObject(body) ? [body] : arrayItems(body)),
      schema: upstreamWellnessActivity,
      map: mapWellnessActivity,
    });
    return activities.toSorted(
      (a, b) => a.date.localeCompare(b.date) || (a.startTime ?? '').localeCompare(b.startTime ?? ''),
    );
  }

  async getWeightGoal(date: string, options: { signal?: AbortSignal } = {}): Promise<WeightGoal | null> {
    const body = await this.getDocument(`${WEIGHT_GOAL_PATH}/${segment(date)}/${segment(date)}`, options);
    const raw = this.single(body, upstreamWeightGoal, 'weight goal');
    return raw ? mapWeightGoal(date, raw) : null;
  }

  async getUserSettings(options: { signal?: AbortSignal } = {}): Promise<UserSettings | null> {
    const raw = this.single(await this.getDocument(USER_SETTINGS_PATH, options), upstreamUserSettings, 'user settings');
    return raw ? mapUserSettings(raw) : null;
  }
}
