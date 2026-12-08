import { z } from 'zod';

/**
 * Normalized domain model exposed by this server. These are NOT Garmin API
 * schemas; provider adapters map upstream payloads into these shapes.
 * Unavailable values are `null`, never zero.
 */

const nullableNumber = z.number().nullable();
const isoDate = z.string().describe('Local calendar date, YYYY-MM-DD');
const isoInstant = z.string().describe('UTC timestamp, ISO 8601');

export const sampleSchema = z.object({
  timestamp: isoInstant,
  value: z.number(),
});
export type Sample = z.infer<typeof sampleSchema>;

export const dailySummarySchema = z.object({
  date: isoDate,
  steps: nullableNumber,
  distanceMeters: nullableNumber,
  activeCalories: nullableNumber,
  totalCalories: nullableNumber,
  restingHeartRateBpm: nullableNumber,
  minHeartRateBpm: nullableNumber,
  maxHeartRateBpm: nullableNumber,
  averageStressLevel: nullableNumber.describe('Garmin stress scale 0-100'),
  bodyBatteryHighest: nullableNumber,
  bodyBatteryLowest: nullableNumber,
  sleepDurationSeconds: nullableNumber,
  intensityMinutes: nullableNumber,
});
export type DailySummary = z.infer<typeof dailySummarySchema>;

export const sleepSchema = z.object({
  date: isoDate.describe('Local date on which the sleep period ended (wake-up date)'),
  startTime: isoInstant.nullable(),
  endTime: isoInstant.nullable(),
  durationSeconds: nullableNumber,
  deepSeconds: nullableNumber,
  lightSeconds: nullableNumber,
  remSeconds: nullableNumber,
  awakeSeconds: nullableNumber,
  sleepScore: nullableNumber,
});
export type Sleep = z.infer<typeof sleepSchema>;

export const bodyBatterySchema = z.object({
  date: isoDate,
  charged: nullableNumber,
  drained: nullableNumber,
  highest: nullableNumber,
  lowest: nullableNumber,
  samples: z.array(sampleSchema).optional(),
});
export type BodyBattery = z.infer<typeof bodyBatterySchema>;

export const heartRateDaySchema = z.object({
  date: isoDate,
  restingBpm: nullableNumber,
  averageBpm: nullableNumber,
  minBpm: nullableNumber,
  maxBpm: nullableNumber,
  samples: z.array(sampleSchema).optional(),
});
export type HeartRateDay = z.infer<typeof heartRateDaySchema>;

export const hrvNightSchema = z.object({
  date: isoDate.describe('Local wake-up date of the night measured'),
  lastNightAverageMs: nullableNumber,
  weeklyAverageMs: nullableNumber,
  baselineLowMs: nullableNumber,
  baselineHighMs: nullableNumber,
  status: z.string().nullable(),
});
export type HrvNight = z.infer<typeof hrvNightSchema>;

export const stressDaySchema = z.object({
  date: isoDate,
  averageLevel: nullableNumber,
  maxLevel: nullableNumber,
  samples: z.array(sampleSchema).optional(),
});
export type StressDay = z.infer<typeof stressDaySchema>;

export const activitySchema = z.object({
  id: z.string(),
  type: z.string().describe('Normalized lowercase activity type, e.g. running, strength_training'),
  name: z.string().nullable(),
  startTime: isoInstant,
  durationSeconds: nullableNumber,
  distanceMeters: nullableNumber,
  calories: nullableNumber,
  averageHeartRateBpm: nullableNumber,
  maxHeartRateBpm: nullableNumber,
});
export type Activity = z.infer<typeof activitySchema>;

export const activityDetailsSchema = activitySchema.extend({
  elevationGainMeters: nullableNumber,
  averageSpeedMps: nullableNumber,
  maxSpeedMps: nullableNumber,
  trainingEffectAerobic: nullableNumber,
  trainingEffectAnaerobic: nullableNumber,
  laps: z
    .array(
      z.object({
        index: z.number(),
        durationSeconds: nullableNumber,
        distanceMeters: nullableNumber,
        averageHeartRateBpm: nullableNumber,
      }),
    )
    .nullable(),
});
export type ActivityDetails = z.infer<typeof activityDetailsSchema>;

export const stepsDaySchema = z.object({
  date: isoDate,
  steps: nullableNumber,
  distanceMeters: nullableNumber,
  goal: nullableNumber,
});
export type StepsDay = z.infer<typeof stepsDaySchema>;

export const weightMeasurementSchema = z.object({
  date: isoDate,
  timestamp: isoInstant.nullable(),
  weightKg: z.number(),
  bmi: nullableNumber,
  bodyFatPercent: nullableNumber,
});
export type WeightMeasurement = z.infer<typeof weightMeasurementSchema>;

export const fitnessAgeComponentSchema = z.object({
  key: z.string().describe('Component name as reported by Garmin (e.g. vigorous days, resting heart rate, BMI)'),
  value: nullableNumber.describe('Current value'),
  targetValue: nullableNumber.describe('Value that would give the best possible fitness age'),
  improvementValue: nullableNumber.describe('Difference between current and target value'),
  potentialAge: nullableNumber.describe('Fitness age if the target were reached'),
  priority: nullableNumber,
  stale: z.boolean().nullable().describe('True if the input has not been updated recently'),
  lastMeasurementDate: z.string().nullable(),
});
export type FitnessAgeComponent = z.infer<typeof fitnessAgeComponentSchema>;

export const fitnessAgeSchema = z.object({
  date: isoDate.describe('Date the value is valid as of (latest calculation on or before it)'),
  fitnessAge: nullableNumber.describe('Years'),
  chronologicalAge: nullableNumber.describe('Actual age in years'),
  achievableFitnessAge: nullableNumber.describe('Best reachable fitness age in years'),
  previousFitnessAge: nullableNumber.describe('Previous calculated fitness age in years'),
  lastUpdated: z.string().nullable().describe('When Garmin last recalculated it'),
  invalidReason: z.string().nullable().describe('Why no fitness age is available, if so'),
  components: z.array(fitnessAgeComponentSchema),
});
export type FitnessAge = z.infer<typeof fitnessAgeSchema>;

export const vo2MaxDaySchema = z.object({
  date: isoDate,
  generic: nullableNumber.describe('VO2 max (ml/kg/min) from running and walking'),
  cycling: nullableNumber.describe('VO2 max (ml/kg/min) from cycling'),
});
export type Vo2MaxDay = z.infer<typeof vo2MaxDaySchema>;

export const heartRateZoneSetSchema = z.object({
  sport: z.string().describe('Lowercase sport the zones apply to, e.g. default, running, cycling'),
  trainingMethod: z
    .string()
    .nullable()
    .describe('How the zones are calculated: hr_max, lactate_threshold, hr_reserve, custom'),
  restingHeartRateBpm: nullableNumber,
  maxHeartRateBpm: nullableNumber,
  lactateThresholdBpm: nullableNumber,
  zones: z.array(
    z.object({
      zone: z.number().describe('Zone number 1-5'),
      lowBpm: z.number().describe('Lower boundary (bpm)'),
      highBpm: nullableNumber.describe("Upper boundary (bpm): the next zone's lower boundary, or max heart rate"),
    }),
  ),
});
export type HeartRateZoneSet = z.infer<typeof heartRateZoneSetSchema>;

export const spo2DaySchema = z.object({
  date: isoDate,
  averagePercent: nullableNumber.describe('Average SpO2 (%) for the day'),
  lowestPercent: nullableNumber,
  latestPercent: nullableNumber,
  latestTime: isoInstant.nullable(),
  sevenDayAveragePercent: nullableNumber,
  sleepAveragePercent: nullableNumber.describe('Average SpO2 (%) during sleep'),
  hourly: z.array(sampleSchema).describe('Hourly average SpO2 (%)'),
});
export type Spo2Day = z.infer<typeof spo2DaySchema>;

export const hydrationDaySchema = z.object({
  date: isoDate,
  intakeMl: nullableNumber.describe('Fluid logged for the day (ml)'),
  goalMl: nullableNumber,
  sweatLossMl: nullableNumber.describe('Estimated sweat loss (ml)'),
  activityIntakeMl: nullableNumber.describe('Fluid logged during activities (ml)'),
});
export type HydrationDay = z.infer<typeof hydrationDaySchema>;

const macrosShape = {
  calories: nullableNumber.describe('kcal'),
  carbsGrams: nullableNumber,
  proteinGrams: nullableNumber,
  fatGrams: nullableNumber,
};

export const nutritionDaySchema = z.object({
  date: isoDate,
  totals: z.object(macrosShape),
  goals: z
    .object({ ...macrosShape, adjustedCalories: nullableNumber.describe('Calorie goal including activity') })
    .nullable(),
  meals: z.array(
    z.object({
      name: z.string().nullable(),
      totals: z.object(macrosShape),
      foods: z.array(
        z.object({
          name: z.string().nullable(),
          brand: z.string().nullable(),
          servings: nullableNumber,
          servingUnit: z.string().nullable(),
          ...macrosShape,
        }),
      ),
    }),
  ),
});
export type NutritionDay = z.infer<typeof nutritionDaySchema>;

export const menstrualCycleSchema = z.object({
  date: isoDate.describe('Date the summary was requested for'),
  cycleStartDate: z.string().nullable(),
  dayInCycle: nullableNumber,
  predictedCycleLengthDays: nullableNumber,
  periodLengthDays: nullableNumber,
  currentPhaseId: nullableNumber.describe('Garmin phase identifier, passed through unchanged'),
  lengthOfCurrentPhaseDays: nullableNumber,
  daysUntilNextPhase: nullableNumber,
  fertileWindowStartDay: nullableNumber.describe('Cycle day on which the fertile window starts'),
  fertileWindowLengthDays: nullableNumber,
  lutealPhaseStartDay: nullableNumber.describe('Cycle day on which the luteal phase starts'),
  predictedOvulationDate: z.string().nullable(),
  cycleType: z.string().nullable(),
  predictedCycle: z.boolean().nullable().describe('True if this cycle is predicted, not logged'),
  pregnancyCycle: z.boolean().nullable(),
  pregnancyWeek: nullableNumber,
  dueDate: z.string().nullable(),
});
export type MenstrualCycle = z.infer<typeof menstrualCycleSchema>;

export const wellnessActivitySchema = z.object({
  id: z.string().nullable(),
  date: isoDate,
  name: z.string().nullable(),
  type: z.string().nullable().describe('Lowercase type, e.g. health_monitoring'),
  startTime: isoInstant.nullable(),
  endTime: isoInstant.nullable(),
  durationSeconds: nullableNumber,
  metrics: z.array(
    z.object({
      type: z.string().describe('Lowercase metric, e.g. heart_rate, stress, respiration, spo2, rmssd_hrv'),
      min: nullableNumber,
      max: nullableNumber,
      average: nullableNumber,
    }),
  ),
  heartRateZones: z.array(z.object({ zone: z.number(), seconds: nullableNumber, lowBpm: nullableNumber })),
});
export type WellnessActivity = z.infer<typeof wellnessActivitySchema>;

export const weightGoalSchema = z.object({
  date: isoDate,
  goalKg: nullableNumber,
  goalName: z.string().nullable(),
  goalStartDate: z.string().nullable(),
  goalEndDate: z.string().nullable(),
  rangeLowKg: nullableNumber.describe('Lower end of the current target range'),
  rangeHighKg: nullableNumber.describe('Upper end of the current target range'),
});
export type WeightGoal = z.infer<typeof weightGoalSchema>;

export const userSettingsSchema = z.object({
  measurementSystem: z.string().nullable(),
  locale: z.string().nullable(),
  timeZone: z.string().nullable(),
  firstDayOfWeek: z.string().nullable(),
  timeFormat: z.string().nullable(),
  dateFormat: z.string().nullable(),
  numberFormat: z.string().nullable(),
  hydrationUnit: z.string().nullable(),
  glucoseUnit: z.string().nullable(),
  wheelchairMode: z.boolean().nullable(),
  trainingDays: z.array(z.string()),
  longTrainingDays: z.array(z.string()),
});
export type UserSettings = z.infer<typeof userSettingsSchema>;

export const METRICS = [
  'dailySummary',
  'sleep',
  'bodyBattery',
  'heartRate',
  'hrv',
  'stress',
  'activities',
  'activityDetails',
  'steps',
  'weight',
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
] as const;
export type Metric = (typeof METRICS)[number];

/** Lowercase snake_case normalization for activity types from any provider. */
export function normalizeActivityType(raw: string): string {
  return (
    raw
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '') || 'other'
  );
}
