import { z } from 'zod';
import {
  normalizeActivityType,
  type Activity,
  type ActivityDetails,
  type BodyBattery,
  type FitnessAge,
  type FitnessAgeComponent,
  type HeartRateDay,
  type HrvNight,
  type Sample,
  type Sleep,
  type StepsDay,
  type StressDay,
  type Vo2MaxDay,
  type WeightMeasurement,
} from './types.js';

/**
 * Upstream schemas and mappers for the Garmin Connect Personal API.
 *
 * Every schema here is tolerant: fields are optional and nullable, unknown
 * fields are ignored, and field names come only from the official OpenAPI
 * document. Mappers return domain objects where unavailable values are null.
 */

const num = z.number().nullish();
/** Timestamps arrive as epoch milliseconds, numeric strings or ISO strings, depending on the endpoint. */
const instantLike = z.union([z.number(), z.string()]).nullish();

export function value(v: number | null | undefined): number | null {
  return v ?? null;
}

/** Garmin uses negative sentinels (e.g. -1, -2) for "not enough data" on gauge-style values. */
export function gauge(v: number | null | undefined): number | null {
  return v === null || v === undefined || v < 0 ? null : v;
}

/** Treats 0 as "not recorded" for values where a real zero is not meaningful (durations, distances). */
function positive(v: number | null | undefined): number | null {
  return v === null || v === undefined || v <= 0 ? null : v;
}

const NO_OFFSET = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/;

/**
 * Converts an upstream UTC timestamp to ISO 8601. Strings without an offset
 * are UTC per the API documentation ("in GMT ... without a UTC offset").
 */
export function toIsoInstant(raw: number | string | null | undefined): string | null {
  if (raw === null || raw === undefined) return null;
  let ms: number;
  if (typeof raw === 'number') {
    ms = raw;
  } else {
    const s = raw.trim();
    if (s === '') return null;
    if (/^-?\d+$/.test(s)) ms = Number(s);
    else if (NO_OFFSET.test(s)) ms = Date.parse(`${s.replace(' ', 'T')}Z`);
    else ms = Date.parse(s);
  }
  if (!Number.isFinite(ms) || ms <= 0) return null;
  const d = new Date(ms);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/** True if any field other than `date` (and optional `samples`) is non-null. */
export function hasValues(entry: object): boolean {
  return Object.entries(entry).some(([k, v]) => k !== 'date' && k !== 'samples' && v !== null && v !== undefined);
}

// ---------------------------------------------------------------------------
// Value arrays (Body Battery, heart rate): rows described by column descriptors.

const valueRows = z.array(z.array(z.unknown()).nullish()).nullish();

function columnIndex(descriptors: { index: number; key: string }[] | undefined, key: string, fallback: number): number {
  return descriptors?.find((d) => d.key === key)?.index ?? fallback;
}

/** Extracts [timestamp, value] readings from descriptor-indexed rows, skipping gaps and sentinels. */
export function readings(
  rows: z.infer<typeof valueRows>,
  descriptors: { index: number; key: string }[] | undefined,
  valueKey: string,
): Sample[] {
  const ts = columnIndex(descriptors, 'timestamp', 0);
  const val = columnIndex(descriptors, valueKey, 1);
  const out: Sample[] = [];
  for (const row of rows ?? []) {
    if (!row) continue;
    const t = row[ts];
    const v = row[val];
    if (typeof v !== 'number' || v < 0) continue;
    const timestamp = typeof t === 'number' || typeof t === 'string' ? toIsoInstant(t) : null;
    if (timestamp) out.push({ timestamp, value: v });
  }
  return out.sort((a, b) => a.timestamp.localeCompare(b.timestamp));
}

function extremes(samples: Sample[]): { min: number | null; max: number | null } {
  if (samples.length === 0) return { min: null, max: null };
  const values = samples.map((s) => s.value);
  return { min: Math.min(...values), max: Math.max(...values) };
}

// ---------------------------------------------------------------------------
// Sleep: GET /sleep-service/sleep/dailySleepSummariesByDate -> DailySleepDTO[]

export const upstreamSleep = z.object({
  calendarDate: z.string(),
  sleepTimeSeconds: num,
  sleepStartTimestampGMT: instantLike,
  sleepEndTimestampGMT: instantLike,
  deepSleepSeconds: num,
  lightSleepSeconds: num,
  remSleepSeconds: num,
  awakeSleepSeconds: num,
  sleepScores: z.unknown().optional(),
});

/** `sleepScores` is a map of SleepScoreItem; the overall score's key is not documented, `overall` is assumed. */
function overallSleepScore(scores: unknown): number | null {
  if (typeof scores !== 'object' || scores === null) return null;
  const overall = (scores as Record<string, unknown>).overall;
  if (typeof overall !== 'object' || overall === null) return null;
  const v = (overall as Record<string, unknown>).value;
  return typeof v === 'number' && v >= 0 ? v : null;
}

export function mapSleep(raw: z.infer<typeof upstreamSleep>): Sleep | null {
  const durationSeconds = positive(raw.sleepTimeSeconds);
  // Garmin returns placeholder rows for nights without a recorded sleep.
  if (durationSeconds === null) return null;
  return {
    date: raw.calendarDate,
    startTime: toIsoInstant(raw.sleepStartTimestampGMT),
    endTime: toIsoInstant(raw.sleepEndTimestampGMT),
    durationSeconds,
    deepSeconds: gauge(raw.deepSleepSeconds),
    lightSeconds: gauge(raw.lightSleepSeconds),
    remSeconds: gauge(raw.remSleepSeconds),
    awakeSeconds: gauge(raw.awakeSleepSeconds),
    sleepScore: overallSleepScore(raw.sleepScores),
  };
}

// ---------------------------------------------------------------------------
// Body Battery: GET /wellness-service/wellness/bodyBattery/reports/daily -> BodyBatteryDailyReportDTO[]

const bodyBatteryDescriptor = z
  .object({ bodyBatteryValueDescriptorIndex: z.number(), bodyBatteryValueDescriptorKey: z.string() })
  .transform((d) => ({ index: d.bodyBatteryValueDescriptorIndex, key: d.bodyBatteryValueDescriptorKey }));

export const upstreamBodyBattery = z.object({
  date: z.string(),
  charged: num,
  drained: num,
  bodyBatteryValuesArray: valueRows,
  bodyBatteryValueDescriptorDTOList: z.array(bodyBatteryDescriptor).nullish(),
});

export function mapBodyBattery(raw: z.infer<typeof upstreamBodyBattery>, includeSamples: boolean): BodyBattery {
  const samples = readings(
    raw.bodyBatteryValuesArray,
    raw.bodyBatteryValueDescriptorDTOList ?? undefined,
    'bodyBatteryLevel',
  );
  const { min, max } = extremes(samples);
  return {
    date: raw.date,
    charged: gauge(raw.charged),
    drained: gauge(raw.drained),
    highest: max,
    lowest: min,
    ...(includeSamples ? { samples } : {}),
  };
}

// ---------------------------------------------------------------------------
// Heart rate: GET /wellness-service/wellness/dailyHeartRate?date= -> DailyHeartRateDTO

export const upstreamHeartRate = z.object({
  maxHeartRate: num,
  minHeartRate: num,
  restingHeartRate: num,
  heartRateValues: valueRows,
  heartRateValueDescriptors: z.array(z.object({ index: z.number(), key: z.string() })).nullish(),
});

export function mapHeartRate(
  date: string,
  raw: z.infer<typeof upstreamHeartRate>,
  includeSamples: boolean,
): HeartRateDay {
  const samples = readings(raw.heartRateValues, raw.heartRateValueDescriptors ?? undefined, 'heartrate');
  // The API has no daily average; this is the mean of the day's readings, calculated here.
  const averageBpm =
    samples.length === 0 ? null : Math.round(samples.reduce((acc, s) => acc + s.value, 0) / samples.length);
  return {
    date,
    restingBpm: positive(raw.restingHeartRate),
    averageBpm,
    minBpm: positive(raw.minHeartRate),
    maxBpm: positive(raw.maxHeartRate),
    ...(includeSamples ? { samples } : {}),
  };
}

// ---------------------------------------------------------------------------
// HRV: GET /hrv-service/hrv/daily/{fromDate}/{toDate} -> HrvDailySummaryDTO

export const upstreamHrvSummary = z.object({
  calendarDate: z.string(),
  weeklyAvg: num,
  lastNightAvg: num,
  baseline: z.object({ balancedLow: num, balancedUpper: num }).partial().nullish(),
  status: z.string().nullish(),
});
export const upstreamHrvDocument = z.object({ hrvSummaries: z.array(z.unknown()).nullish() }).nullish();

export function mapHrv(raw: z.infer<typeof upstreamHrvSummary>): HrvNight {
  const status = raw.status?.trim().toLowerCase();
  return {
    date: raw.calendarDate,
    lastNightAverageMs: positive(raw.lastNightAvg),
    weeklyAverageMs: positive(raw.weeklyAvg),
    baselineLowMs: positive(raw.baseline?.balancedLow),
    baselineHighMs: positive(raw.baseline?.balancedUpper),
    status: !status || status === 'none' || status === 'invalid' ? null : status,
  };
}

// ---------------------------------------------------------------------------
// Stress: GET /usersummary-service/stats/stress/daily/{start}/{end} -> MultiValueWellnessChartItemDTO[]

export const upstreamStress = z.object({
  calendarDate: z.string(),
  values: z.record(z.string(), z.number().nullish()).nullish(),
});

export function mapStress(raw: z.infer<typeof upstreamStress>): StressDay {
  return {
    date: raw.calendarDate,
    averageLevel: gauge(raw.values?.overallStressLevel),
    // This endpoint reports the overall level and time per stress band, not a daily maximum.
    maxLevel: null,
  };
}

// ---------------------------------------------------------------------------
// Steps: GET /usersummary-service/stats/steps/daily/{start}/{end} -> StepsDailyStatDTO[]

export const upstreamSteps = z.object({
  calendarDate: z.string(),
  totalSteps: num,
  totalDistance: num,
  stepGoal: num,
});

export function mapSteps(raw: z.infer<typeof upstreamSteps>): StepsDay | null {
  const steps = gauge(raw.totalSteps);
  const distanceMeters = gauge(raw.totalDistance);
  // Days without a synced device come back as zeros; treat them as missing.
  if (!steps && !distanceMeters) return null;
  return { date: raw.calendarDate, steps, distanceMeters, goal: positive(raw.stepGoal) };
}

// ---------------------------------------------------------------------------
// Weight: GET /weight-service/weight/all/{start}/{end} -> DateWeightDTO[]

export const upstreamWeight = z.object({
  calendarDate: z.string(),
  weight: num,
  bmi: num,
  bodyFat: num,
  timestampGMT: instantLike,
});

/** No adult weighs 500 kg; a larger value means the payload is in grams. */
const GRAMS_THRESHOLD = 500;

export function mapWeight(raw: z.infer<typeof upstreamWeight>): WeightMeasurement | null {
  const w = positive(raw.weight);
  if (w === null) return null;
  return {
    date: raw.calendarDate,
    timestamp: toIsoInstant(raw.timestampGMT),
    weightKg: w > GRAMS_THRESHOLD ? w / 1000 : w,
    bmi: positive(raw.bmi),
    bodyFatPercent: positive(raw.bodyFat),
  };
}

// ---------------------------------------------------------------------------
// Activities: GET /activitylist-service/activities/search/activities -> SummarizedActivityDTO[]

const activityId = z.union([z.number(), z.string()]);
const activityType = z.object({ typeKey: z.string().nullish() }).partial().nullish();

export const upstreamActivity = z.object({
  activityId,
  activityName: z.string().nullish(),
  activityType,
  beginTimestamp: num,
  startTimeGMT: z.string().nullish(),
  duration: num,
  distance: num,
  calories: num,
  averageHR: num,
  maxHR: num,
});

export function mapActivity(raw: z.infer<typeof upstreamActivity>): Activity | null {
  const startTime = toIsoInstant(raw.beginTimestamp) ?? toIsoInstant(raw.startTimeGMT);
  if (startTime === null) return null;
  return {
    id: String(raw.activityId),
    type: normalizeActivityType(raw.activityType?.typeKey ?? 'other'),
    name: raw.activityName ?? null,
    startTime,
    durationSeconds: positive(raw.duration),
    distanceMeters: positive(raw.distance),
    calories: positive(raw.calories),
    averageHeartRateBpm: positive(raw.averageHR),
    maxHeartRateBpm: positive(raw.maxHR),
  };
}

// ---------------------------------------------------------------------------
// Activity details: GET /activity-service/activity/{activityId} -> ActivitySummaryDTO

export const upstreamActivityDetails = z.object({
  activityId,
  activityName: z.string().nullish(),
  activityTypeDTO: activityType,
  summaryDTO: z
    .object({
      startTimeGMT: z.string().nullish(),
      duration: num,
      distance: num,
      calories: num,
      averageHR: num,
      maxHR: num,
      elevationGain: num,
      averageSpeed: num,
      maxSpeed: num,
      trainingEffect: num,
      anaerobicTrainingEffect: num,
    })
    .partial()
    .nullish(),
});

export function mapActivityDetails(raw: z.infer<typeof upstreamActivityDetails>): ActivityDetails | null {
  const s = raw.summaryDTO;
  const startTime = toIsoInstant(s?.startTimeGMT);
  if (startTime === null) return null;
  return {
    id: String(raw.activityId),
    type: normalizeActivityType(raw.activityTypeDTO?.typeKey ?? 'other'),
    name: raw.activityName ?? null,
    startTime,
    durationSeconds: positive(s?.duration),
    distanceMeters: positive(s?.distance),
    calories: positive(s?.calories),
    averageHeartRateBpm: positive(s?.averageHR),
    maxHeartRateBpm: positive(s?.maxHR),
    elevationGainMeters: gauge(s?.elevationGain),
    averageSpeedMps: positive(s?.averageSpeed),
    maxSpeedMps: positive(s?.maxSpeed),
    trainingEffectAerobic: gauge(s?.trainingEffect),
    trainingEffectAnaerobic: gauge(s?.anaerobicTrainingEffect),
    // The documented API exposes typed split summaries, not laps.
    laps: null,
  };
}

// ---------------------------------------------------------------------------
// Fitness age: GET /fitnessage-service/fitnessage/v2/{calendarDate} -> FitnessAgeDTO[]

const upstreamFitnessAgeComponent = z.object({
  value: num,
  targetValue: num,
  improvementValue: num,
  potentialAge: num,
  priority: num,
  stale: z.boolean().nullish(),
  lastMeasurementDate: z.string().nullish(),
});

export const upstreamFitnessAge = z.object({
  chronologicalAge: num,
  fitnessAge: num,
  achievableFitnessAge: num,
  previousFitnessAge: num,
  // Component names are not listed in the OpenAPI document, so they are passed through unchanged.
  components: z.record(z.string(), upstreamFitnessAgeComponent.nullish()).nullish(),
  lastUpdated: instantLike,
  invalidReason: z.string().nullish(),
});

export function mapFitnessAge(date: string, raw: z.infer<typeof upstreamFitnessAge>): FitnessAge | null {
  const components: FitnessAgeComponent[] = Object.entries(raw.components ?? {})
    .filter((entry): entry is [string, NonNullable<(typeof entry)[1]>] => entry[1] !== null && entry[1] !== undefined)
    .map(([key, c]) => ({
      key,
      value: value(c.value),
      targetValue: value(c.targetValue),
      improvementValue: value(c.improvementValue),
      potentialAge: positive(c.potentialAge),
      priority: value(c.priority),
      stale: c.stale ?? null,
      lastMeasurementDate: c.lastMeasurementDate ?? null,
    }))
    .sort((a, b) => (a.priority ?? Infinity) - (b.priority ?? Infinity));
  const result: FitnessAge = {
    date,
    fitnessAge: positive(raw.fitnessAge),
    chronologicalAge: positive(raw.chronologicalAge),
    achievableFitnessAge: positive(raw.achievableFitnessAge),
    previousFitnessAge: positive(raw.previousFitnessAge),
    lastUpdated: toIsoInstant(raw.lastUpdated),
    invalidReason: raw.invalidReason?.trim() || null,
    components,
  };
  return result.fitnessAge === null && result.invalidReason === null && components.length === 0 ? null : result;
}

// ---------------------------------------------------------------------------
// VO2 max: GET /metrics-service/metrics/maxmet/daily/{start}/{end} -> MaxMetDTO[]

const upstreamVo2 = z
  .object({ calendarDate: z.string().nullish(), vo2MaxPreciseValue: num, vo2MaxValue: num })
  .nullish();
export const upstreamMaxMet = z.object({ generic: upstreamVo2, cycling: upstreamVo2 });

export function mapVo2Max(raw: z.infer<typeof upstreamMaxMet>): Vo2MaxDay | null {
  const date = raw.generic?.calendarDate ?? raw.cycling?.calendarDate;
  if (!date) return null;
  const pick = (v: z.infer<typeof upstreamVo2>) => positive(v?.vo2MaxPreciseValue ?? v?.vo2MaxValue);
  return { date: date.slice(0, 10), generic: pick(raw.generic), cycling: pick(raw.cycling) };
}
