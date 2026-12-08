import { z } from 'zod';
import {
  normalizeActivityType,
  type Activity,
  type ActivityDetails,
  type BodyBattery,
  type FitnessAge,
  type FitnessAgeComponent,
  type HeartRateDay,
  type HeartRateZoneSet,
  type HrvNight,
  type HydrationDay,
  type MenstrualCycle,
  type NutritionDay,
  type Sample,
  type Sleep,
  type Spo2Day,
  type StepsDay,
  type StressDay,
  type UserSettings,
  type Vo2MaxDay,
  type WeightGoal,
  type WeightMeasurement,
  type WellnessActivity,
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
  return out.toSorted((a, b) => a.timestamp.localeCompare(b.timestamp));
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
    .toSorted((a, b) => (a.priority ?? Infinity) - (b.priority ?? Infinity));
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

// ---------------------------------------------------------------------------
// Shared helpers for the newer endpoints. `ConnectDate` and `ConnectTimestamp` are documented as
// `{ date, localDate }` objects, but similar fields elsewhere arrive as plain strings or epoch numbers,
// so all three shapes are accepted.

const ISO_DATE_PREFIX = /^(\d{4}-\d{2}-\d{2})/;

/** Reads a local calendar date (YYYY-MM-DD) from a string, an epoch number or a ConnectDate object. */
export function toLocalDate(raw: unknown): string | null {
  if (typeof raw === 'string') return ISO_DATE_PREFIX.exec(raw.trim())?.[1] ?? null;
  if (typeof raw === 'number') return toIsoInstant(raw)?.slice(0, 10) ?? null;
  if (typeof raw === 'object' && raw !== null) {
    const o = raw as Record<string, unknown>;
    return toLocalDate(o.localDate) ?? toLocalDate(o.date);
  }
  return null;
}

/** Reads a UTC instant from a string, an epoch number or a ConnectTimestamp object. */
export function toConnectInstant(raw: unknown): string | null {
  if (typeof raw === 'string' || typeof raw === 'number') return toIsoInstant(raw);
  if (typeof raw === 'object' && raw !== null) return toConnectInstant((raw as Record<string, unknown>).date);
  return null;
}

function text(v: string | null | undefined): string | null {
  const t = v?.trim();
  return t ? t : null;
}

function lower(v: string | null | undefined): string | null {
  return text(v)?.toLowerCase() ?? null;
}

/** Parses each item on its own so one malformed entry does not drop the rest. */
function parseEach<S extends z.ZodType>(items: unknown[] | null | undefined, schema: S): z.infer<S>[] {
  const out: z.infer<S>[] = [];
  for (const item of items ?? []) {
    const r = schema.safeParse(item);
    if (r.success) out.push(r.data);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Heart rate zones: GET /biometric-service/heartRateZones/v2 -> HeartRateZonesDTO[]

export const upstreamHeartRateZones = z.object({
  trainingMethod: z.string().nullish(),
  restingHeartRateUsed: num,
  lactateThresholdHeartRateUsed: num,
  zone1Floor: num,
  zone2Floor: num,
  zone3Floor: num,
  zone4Floor: num,
  zone5Floor: num,
  maxHeartRateUsed: num,
  sport: z.string().nullish(),
});

export function mapHeartRateZones(raw: z.infer<typeof upstreamHeartRateZones>): HeartRateZoneSet | null {
  const floors = [raw.zone1Floor, raw.zone2Floor, raw.zone3Floor, raw.zone4Floor, raw.zone5Floor].map(positive);
  const max = positive(raw.maxHeartRateUsed);
  const zones: HeartRateZoneSet['zones'] = [];
  floors.forEach((low, i) => {
    if (low === null) return;
    const next = floors.slice(i + 1).find((v) => v !== null) ?? max;
    zones.push({ zone: i + 1, lowBpm: low, highBpm: next ?? null });
  });
  if (zones.length === 0) return null;
  return {
    sport: lower(raw.sport) ?? 'default',
    trainingMethod: lower(raw.trainingMethod),
    restingHeartRateBpm: positive(raw.restingHeartRateUsed),
    maxHeartRateBpm: max,
    lactateThresholdBpm: positive(raw.lactateThresholdHeartRateUsed),
    zones,
  };
}

// ---------------------------------------------------------------------------
// SpO2: GET /wellness-service/wellness/daily/spo2acclimation/{calendarDate} -> DailySpO2DTO

const spo2Descriptor = z
  .object({ spo2ValueDescIndex: z.number(), spo2ValueDescKey: z.string() })
  .transform((d) => ({ index: d.spo2ValueDescIndex, key: d.spo2ValueDescKey }));

export const upstreamSpo2 = z.object({
  averageSpO2: num,
  lowestSpO2: num,
  lastSevenDaysAvgSpO2: num,
  latestSpO2: num,
  latestSpO2TimestampGMT: instantLike,
  avgSleepSpO2: num,
  spO2HourlyAverages: valueRows,
  spO2HourlyAveragesDescriptorList: z.array(spo2Descriptor).nullish(),
});

export function mapSpo2(date: string, raw: z.infer<typeof upstreamSpo2>): Spo2Day | null {
  const hourly = readings(
    raw.spO2HourlyAverages,
    raw.spO2HourlyAveragesDescriptorList ?? undefined,
    'spo2Level',
  ).filter((s) => s.value > 0);
  const summary = {
    averagePercent: positive(raw.averageSpO2),
    lowestPercent: positive(raw.lowestSpO2),
    latestPercent: positive(raw.latestSpO2),
    latestTime: toIsoInstant(raw.latestSpO2TimestampGMT),
    sevenDayAveragePercent: positive(raw.lastSevenDaysAvgSpO2),
    sleepAveragePercent: positive(raw.avgSleepSpO2),
  };
  if (hourly.length === 0 && !hasValues(summary)) return null;
  return { date, ...summary, hourly };
}

// ---------------------------------------------------------------------------
// Hydration: GET /usersummary-service/stats/hydration/daily/{start}/{end} -> HydrationDailyStatDTO[]

export const upstreamHydration = z.object({
  calendarDate: z.string(),
  valueInML: num,
  goalInML: num,
  sweatLossInML: num,
  activityIntakeInML: num,
});

export function mapHydration(raw: z.infer<typeof upstreamHydration>): HydrationDay | null {
  const intakeMl = positive(raw.valueInML);
  const sweatLossMl = positive(raw.sweatLossInML);
  const activityIntakeMl = positive(raw.activityIntakeInML);
  // A goal alone means nothing was logged that day.
  if (intakeMl === null && sweatLossMl === null && activityIntakeMl === null) return null;
  return {
    date: raw.calendarDate.slice(0, 10),
    intakeMl,
    goalMl: positive(raw.goalInML),
    sweatLossMl,
    activityIntakeMl,
  };
}

// ---------------------------------------------------------------------------
// Nutrition: GET /nutrition-service/food/logs/{date} -> DailyNutritionLogDTO

const upstreamMacros = z.object({ calories: num, carbs: num, protein: num, fat: num }).partial().nullish();

const upstreamLoggedFood = z.object({
  foodMetaData: z.object({ foodName: z.string().nullish(), brandName: z.string().nullish() }).nullish(),
  nutritionContent: z
    .object({
      calories: num,
      carbs: num,
      protein: num,
      fat: num,
      numberOfUnits: num,
      servingUnit: z.string().nullish(),
    })
    .nullish(),
});

const upstreamMeal = z.object({
  meal: z
    .object({ mealName: z.string().nullish(), defaultMealName: z.string().nullish(), displayOrder: num })
    .nullish(),
  mealNutritionContent: upstreamMacros,
  loggedFoods: z.array(z.unknown()).nullish(),
});

export const upstreamNutrition = z.object({
  dailyNutritionContent: upstreamMacros,
  dailyNutritionGoals: z.object({ calories: num, carbs: num, protein: num, fat: num, adjustedCalories: num }).nullish(),
  mealDetails: z.array(z.unknown()).nullish(),
});

function macros(m: z.infer<typeof upstreamMacros>): NutritionDay['totals'] {
  return {
    calories: gauge(m?.calories),
    carbsGrams: gauge(m?.carbs),
    proteinGrams: gauge(m?.protein),
    fatGrams: gauge(m?.fat),
  };
}

export function mapNutrition(date: string, raw: z.infer<typeof upstreamNutrition>): NutritionDay | null {
  const meals = parseEach(raw.mealDetails, upstreamMeal)
    .toSorted((a, b) => (a.meal?.displayOrder ?? Infinity) - (b.meal?.displayOrder ?? Infinity))
    .map((m) => ({
      name: text(m.meal?.mealName) ?? text(m.meal?.defaultMealName),
      totals: macros(m.mealNutritionContent),
      foods: parseEach(m.loggedFoods, upstreamLoggedFood).map((f) => ({
        name: text(f.foodMetaData?.foodName),
        brand: text(f.foodMetaData?.brandName),
        servings: positive(f.nutritionContent?.numberOfUnits),
        servingUnit: text(f.nutritionContent?.servingUnit),
        ...macros(f.nutritionContent),
      })),
    }))
    .filter((m) => m.foods.length > 0 || (m.totals.calories ?? 0) > 0);
  const totals = macros(raw.dailyNutritionContent);
  if (meals.length === 0 && !totals.calories) return null;
  const g = raw.dailyNutritionGoals;
  const goals = g
    ? {
        calories: positive(g.calories),
        carbsGrams: positive(g.carbs),
        proteinGrams: positive(g.protein),
        fatGrams: positive(g.fat),
        adjustedCalories: positive(g.adjustedCalories),
      }
    : null;
  return { date, totals, goals: goals && hasValues(goals) ? goals : null, meals };
}

// ---------------------------------------------------------------------------
// Menstrual cycle: GET /periodichealth-service/menstrualcycle/summary/{calendarDate} -> MenstrualCycleSummaryDTO

export const upstreamMenstrualCycle = z.object({
  currentPhase: num,
  cycleType: z.string().nullish(),
  dayInCycle: num,
  daysUntilNextPhase: num,
  lengthOfCurrentPhase: num,
  fertileWindowStart: num,
  lengthOfFertileWindow: num,
  lutealPhaseStart: num,
  periodLength: num,
  predictedCycleLength: num,
  predictedCycle: z.boolean().nullish(),
  pregnancyCycle: z.boolean().nullish(),
  numberOfWeek: num,
  startDate: z.unknown().optional(),
  predictedOvulationDate: z.unknown().optional(),
  dueDate: z.unknown().optional(),
});

export function mapMenstrualCycle(date: string, raw: z.infer<typeof upstreamMenstrualCycle>): MenstrualCycle | null {
  const cycle: MenstrualCycle = {
    date,
    cycleStartDate: toLocalDate(raw.startDate),
    dayInCycle: positive(raw.dayInCycle),
    predictedCycleLengthDays: positive(raw.predictedCycleLength),
    periodLengthDays: positive(raw.periodLength),
    currentPhaseId: gauge(raw.currentPhase),
    lengthOfCurrentPhaseDays: positive(raw.lengthOfCurrentPhase),
    daysUntilNextPhase: gauge(raw.daysUntilNextPhase),
    fertileWindowStartDay: positive(raw.fertileWindowStart),
    fertileWindowLengthDays: positive(raw.lengthOfFertileWindow),
    lutealPhaseStartDay: positive(raw.lutealPhaseStart),
    predictedOvulationDate: toLocalDate(raw.predictedOvulationDate),
    cycleType: lower(raw.cycleType),
    predictedCycle: raw.predictedCycle ?? null,
    pregnancyCycle: raw.pregnancyCycle ?? null,
    pregnancyWeek: positive(raw.numberOfWeek),
    dueDate: toLocalDate(raw.dueDate),
  };
  return cycle.dayInCycle === null && cycle.cycleStartDate === null ? null : cycle;
}

// ---------------------------------------------------------------------------
// Wellness activities: GET /wellnessactivity-service/activity/summary/range/{from}/{until}
// -> WellnessActivitySummaryDTO[]

export const upstreamWellnessActivity = z.object({
  activityUuid: z.unknown().optional(),
  calendarDate: z.unknown().optional(),
  activityName: z.string().nullish(),
  wellnessActivityType: z.string().nullish(),
  startTimestampGMT: z.unknown().optional(),
  endTimestampGMT: z.unknown().optional(),
  summaryTypeDataList: z.array(z.unknown()).nullish(),
  timeInZoneList: z.array(z.unknown()).nullish(),
});

const upstreamSummaryType = z.object({
  summaryType: z.string().nullish(),
  minValue: num,
  maxValue: num,
  avgValue: num,
});
const upstreamTimeInZone = z.object({ zoneNumber: num, millisInZone: num, zoneLowBoundary: num });

function uuidOf(raw: unknown): string | null {
  if (typeof raw === 'string' || typeof raw === 'number') return text(String(raw));
  if (typeof raw === 'object' && raw !== null) return uuidOf((raw as Record<string, unknown>).uuid);
  return null;
}

export function mapWellnessActivity(raw: z.infer<typeof upstreamWellnessActivity>): WellnessActivity | null {
  const startTime = toConnectInstant(raw.startTimestampGMT);
  const endTime = toConnectInstant(raw.endTimestampGMT);
  const date = toLocalDate(raw.calendarDate) ?? startTime?.slice(0, 10) ?? null;
  if (date === null) return null;
  const duration = startTime && endTime ? (Date.parse(endTime) - Date.parse(startTime)) / 1000 : null;
  const type = lower(raw.wellnessActivityType);
  return {
    id: uuidOf(raw.activityUuid),
    date,
    name: text(raw.activityName),
    type: type === 'unknown' ? null : type,
    startTime,
    endTime,
    durationSeconds: positive(duration),
    metrics: parseEach(raw.summaryTypeDataList, upstreamSummaryType).flatMap((m) => {
      const key = lower(m.summaryType);
      return key === null
        ? []
        : [{ type: key, min: gauge(m.minValue), max: gauge(m.maxValue), average: gauge(m.avgValue) }];
    }),
    heartRateZones: parseEach(raw.timeInZoneList, upstreamTimeInZone).flatMap((t) => {
      if (typeof t.zoneNumber !== 'number') return [];
      const ms = gauge(t.millisInZone);
      return [{ zone: t.zoneNumber, seconds: ms === null ? null : ms / 1000, lowBpm: positive(t.zoneLowBoundary) }];
    }),
  };
}

// ---------------------------------------------------------------------------
// Weight goal: GET /goal-service/goal/user/effective/weightgoal/{start}/{end} -> EffectiveWeightGoalDTO

const upstreamGoal = z.object({
  userGoalType: z.string().nullish(),
  goalName: z.string().nullish(),
  goalValue: num,
  startDate: z.unknown().optional(),
  endDate: z.unknown().optional(),
});
const upstreamGoalRange = z.object({
  startDate: z.unknown().optional(),
  endDate: z.unknown().optional(),
  lowWeightGoalInGrams: num,
  highWeightGoalInGrams: num,
});
export const upstreamWeightGoal = z.object({
  userGoals: z.array(z.unknown()).nullish(),
  userGoalRanges: z.array(z.unknown()).nullish(),
});

/** Documented as grams; a value at or below the weight threshold can only be kilograms. */
function goalKg(v: number | null | undefined): number | null {
  const p = positive(v);
  if (p === null) return null;
  return Math.round((p > GRAMS_THRESHOLD ? p / 1000 : p) * 10) / 10;
}

/** The entry effective on `date` (latest start first), or else the most recent one. */
function effectiveOn<T extends { startDate?: unknown; endDate?: unknown }>(items: T[], date: string): T | undefined {
  const sorted = items
    .map((item) => ({ item, start: toLocalDate(item.startDate) ?? '', end: toLocalDate(item.endDate) }))
    .toSorted((a, b) => b.start.localeCompare(a.start));
  return (sorted.find((e) => e.start <= date && (e.end === null || e.end >= date)) ?? sorted[0])?.item;
}

export function mapWeightGoal(date: string, raw: z.infer<typeof upstreamWeightGoal>): WeightGoal | null {
  const goals = parseEach(raw.userGoals, upstreamGoal).filter(
    (g) => goalKg(g.goalValue) !== null && (!g.userGoalType || /weight/i.test(g.userGoalType)),
  );
  const ranges = parseEach(raw.userGoalRanges, upstreamGoalRange).filter(
    (r) => goalKg(r.lowWeightGoalInGrams) !== null || goalKg(r.highWeightGoalInGrams) !== null,
  );
  const goal = effectiveOn(goals, date);
  const range = effectiveOn(ranges, date);
  if (!goal && !range) return null;
  return {
    date,
    goalKg: goalKg(goal?.goalValue),
    goalName: text(goal?.goalName),
    goalStartDate: toLocalDate(goal?.startDate),
    goalEndDate: toLocalDate(goal?.endDate),
    rangeLowKg: goalKg(range?.lowWeightGoalInGrams),
    rangeHighKg: goalKg(range?.highWeightGoalInGrams),
  };
}

// ---------------------------------------------------------------------------
// User settings: GET /userprofile-service/userprofile/settings -> UserSettingsDTO
// The display name and any ids are deliberately not read.

export const upstreamUserSettings = z.object({
  preferredLocale: z.string().nullish(),
  measurementSystem: z.string().nullish(),
  firstDayOfWeek: z.unknown().optional(),
  numberFormat: z.unknown().optional(),
  timeFormat: z.unknown().optional(),
  dateFormat: z.unknown().optional(),
  timeZone: z.string().nullish(),
  hydrationMeasurementUnit: z.string().nullish(),
  glucoseMeasurementUnit: z.string().nullish(),
  wheelchairModeEnabled: z.boolean().nullish(),
  availableTrainingDays: z.array(z.unknown()).nullish(),
  preferredLongTrainingDays: z.array(z.unknown()).nullish(),
});

/** Format fields are UnitFormatDTO / DayOfWeekDTO objects or plain strings. */
function formatKey(raw: unknown): string | null {
  if (typeof raw === 'string') return lower(raw);
  if (typeof raw === 'object' && raw !== null) {
    const o = raw as Record<string, unknown>;
    for (const k of ['formatKey', 'dayName', 'displayFormat']) {
      const v = o[k];
      if (typeof v === 'string' && v.trim()) return lower(v);
    }
  }
  return null;
}

export function mapUserSettings(raw: z.infer<typeof upstreamUserSettings>): UserSettings {
  const days = (v: unknown[] | null | undefined) => (v ?? []).map(formatKey).filter((d): d is string => d !== null);
  return {
    measurementSystem: lower(raw.measurementSystem),
    locale: text(raw.preferredLocale),
    timeZone: text(raw.timeZone),
    firstDayOfWeek: formatKey(raw.firstDayOfWeek),
    timeFormat: formatKey(raw.timeFormat),
    dateFormat: formatKey(raw.dateFormat),
    numberFormat: formatKey(raw.numberFormat),
    hydrationUnit: lower(raw.hydrationMeasurementUnit),
    glucoseUnit: lower(raw.glucoseMeasurementUnit),
    wheelchairMode: raw.wheelchairModeEnabled ?? null,
    trainingDays: days(raw.availableTrainingDays),
    longTrainingDays: days(raw.preferredLongTrainingDays),
  };
}
