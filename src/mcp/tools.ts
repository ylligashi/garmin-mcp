import type { CallToolResult, McpServer, ToolCallback } from '@modelcontextprotocol/server';
import { z } from 'zod';
import {
  activityDetailsSchema,
  activitySchema,
  bodyBatterySchema,
  dailySummarySchema,
  fitnessAgeSchema,
  heartRateDaySchema,
  heartRateZoneSetSchema,
  hrvNightSchema,
  hydrationDaySchema,
  menstrualCycleSchema,
  nutritionDaySchema,
  sleepSchema,
  spo2DaySchema,
  stepsDaySchema,
  stressDaySchema,
  userSettingsSchema,
  vo2MaxDaySchema,
  weightGoalSchema,
  weightMeasurementSchema,
  wellnessActivitySchema,
  type Metric,
} from '../garmin/types.js';
import { envelopeSchema } from '../services/envelope.js';
import { ACTIVITY_LIMIT_MAX, type HealthService } from '../services/health.js';
import { toAppError } from '../utils/errors.js';
import { uiMetaForTool } from './apps.js';
import type { Logger } from '../utils/logging.js';

const date = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD')
  .describe('Local date YYYY-MM-DD in the server time zone');

const statisticSchema = z.object({
  unit: z.string(),
  count: z.number(),
  missing: z.number(),
  mean: z.number().nullable(),
  min: z.number().nullable(),
  max: z.number().nullable(),
});

const derivedStatisticsSchema = z.object({
  derived: z.literal(true).describe('Calculated by this server, not provided by Garmin'),
  method: z.string(),
  values: z.record(z.string(), statisticSchema),
});

const daysOf = <T extends z.ZodType>(day: T) => z.object({ days: z.array(day), statistics: derivedStatisticsSchema });

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;

const DISCLAIMER =
  'Informational only; not medical advice. Missing values are null, never zero. Check `synthetic` and `warnings` in every response.';

function ok(value: object): CallToolResult {
  return {
    content: [{ type: 'text', text: JSON.stringify(value) }],
    structuredContent: { ...value },
  };
}

/** Converts any thrown error into a safe, structured tool error result. */
export function errorResult(error: unknown, logger: Logger, tool: string): CallToolResult {
  const appError = toAppError(error);
  if (appError.code === 'INTERNAL') {
    logger.error('tool failed', {
      tool,
      code: appError.code,
      error: appError.cause instanceof Error ? appError.cause.name : 'unknown',
    });
  } else {
    logger.info('tool returned error', { tool, code: appError.code });
  }
  return { isError: true, content: [{ type: 'text', text: JSON.stringify({ error: appError.toJSON() }) }] };
}

interface ToolDeps {
  service: HealthService;
  logger: Logger;
}

/** Registers read-only tools, limited to metrics the provider supports. */
export function registerTools(server: McpServer, { service, logger }: ToolDeps): string[] {
  const registered: string[] = [];

  const add = <I extends z.ZodObject>(
    metric: Metric,
    name: string,
    config: { title: string; description: string; inputSchema: I; outputSchema: z.ZodType },
    run: (input: z.infer<I>) => Promise<object>,
  ): void => {
    if (!service.supports(metric)) return;
    const meta = uiMetaForTool(name);
    server.registerTool(
      name,
      {
        ...config,
        ...(meta ? { _meta: meta } : {}),
        description: `${config.description} ${DISCLAIMER}`,
        annotations: { title: config.title, ...READ_ONLY },
      },
      // Output typing is enforced by outputSchema validation in the SDK at runtime.
      (async (input: z.infer<I>) => {
        try {
          return ok(await run(input));
        } catch (error) {
          return errorResult(error, logger, name);
        }
      }) as unknown as ToolCallback<I>,
    );
    registered.push(name);
  };

  add(
    'dailySummary',
    'get_daily_summary',
    {
      title: 'Daily summary',
      description:
        'Daily totals for one local date: steps, distance (m), calories (kcal), resting/min/max heart rate (bpm), average stress (0-100), Body Battery high/low, sleep duration (s) and intensity minutes. Defaults to today. Not for sleep questions: use get_sleep, which has duration, stages and score (some providers leave sleep duration null here).',
      inputSchema: z.object({ date: date.optional() }),
      outputSchema: envelopeSchema(dailySummarySchema.nullable()),
    },
    (i) => service.getDailySummary(i.date),
  );

  add(
    'sleep',
    'get_sleep',
    {
      title: 'Sleep',
      description:
        'Sleep for the night that ENDED on the given local date (the wake-up date). Defaults to last night (today). Returns start/end timestamps, duration and stage durations in seconds, and sleep score. For context, also call get_sleep_patterns to compare with recent nights.',
      inputSchema: z.object({ date: date.optional().describe('Wake-up date YYYY-MM-DD') }),
      outputSchema: envelopeSchema(sleepSchema.nullable()),
    },
    (i) => service.getSleep(i.date),
  );

  add(
    'sleep',
    'get_sleep_patterns',
    {
      title: 'Sleep patterns',
      description:
        'Sleep across several nights (default: the 7 nights ending today): per night duration, stages, score and local bedtime/wake time, plus averages and ranges. Use it for trends, consistency, and to compare last night with recent nights.',
      inputSchema: z.object({
        startDate: date.optional().describe('First wake-up date; defaults to 6 days before endDate'),
        endDate: date.optional().describe('Last wake-up date; defaults to today'),
      }),
      outputSchema: envelopeSchema(
        daysOf(
          sleepSchema.extend({
            bedtimeLocal: z.string().nullable().describe('Local clock time HH:MM'),
            wakeTimeLocal: z.string().nullable().describe('Local clock time HH:MM'),
          }),
        ),
      ),
    },
    (i) => service.getSleepPatterns(i.startDate, i.endDate),
  );

  add(
    'dailySummary',
    'get_weekly_summary',
    {
      title: 'Weekly summary',
      description:
        'Seven days ending on endDate (default today): per-day steps, distance, active calories, intensity minutes, resting heart rate, stress, Body Battery and sleep, with weekly totals, averages and a comparison against the 28 days before. Good first call for "how was my week" or "am I recovering".',
      inputSchema: z.object({ endDate: date.optional().describe('Last day of the week; defaults to today') }),
      outputSchema: envelopeSchema(
        z.object({
          days: z.array(
            z.object({
              date: z.string(),
              steps: z.number().nullable(),
              distanceMeters: z.number().nullable(),
              activeCalories: z.number().nullable(),
              intensityMinutes: z.number().nullable(),
              restingHeartRateBpm: z.number().nullable(),
              averageStressLevel: z.number().nullable(),
              bodyBatteryHighest: z.number().nullable(),
              bodyBatteryLowest: z.number().nullable(),
              sleepDurationSeconds: z.number().nullable(),
              sleepScore: z.number().nullable(),
            }),
          ),
          totals: z.object({
            steps: z.number().nullable(),
            distanceMeters: z.number().nullable(),
            activeCalories: z.number().nullable(),
            intensityMinutes: z.number().nullable(),
          }),
          statistics: derivedStatisticsSchema,
          baseline: z.object({
            period: z.object({ startDate: z.string(), endDate: z.string() }),
            daysWithData: z.number(),
          }),
          comparison: z.record(
            z.string(),
            z.object({
              unit: z.string(),
              weekMean: z.number().nullable(),
              baselineMean: z.number().nullable(),
              difference: z.number().nullable(),
              percentChange: z.number().nullable(),
            }),
          ),
        }),
      ),
    },
    (i) => service.getWeeklySummary(i.endDate),
  );

  add(
    'bodyBattery',
    'get_body_battery',
    {
      title: 'Body Battery',
      description:
        'Body Battery energy for one local date: charged, drained, highest and lowest (0-100). Optional 15-minute samples. Defaults to today.',
      inputSchema: z.object({
        date: date.optional(),
        includeSamples: z.boolean().optional().describe('Include intraday readings'),
      }),
      outputSchema: envelopeSchema(bodyBatterySchema.nullable()),
    },
    (i) => service.getBodyBattery(i.date, i.includeSamples ?? false),
  );

  const rangeInput = z.object({
    startDate: date.optional().describe('Inclusive start date; defaults to endDate'),
    endDate: date.optional().describe('Inclusive end date; defaults to today'),
  });
  const sampledRangeInput = rangeInput.extend({
    includeSamples: z.boolean().optional().describe('Include intraday samples (single-day ranges only)'),
  });

  add(
    'heartRate',
    'get_heart_rate',
    {
      title: 'Heart rate',
      description:
        'Per-day resting, average, min and max heart rate (bpm) for an inclusive local date range, with derived statistics. Optional intraday samples for single-day ranges.',
      inputSchema: sampledRangeInput,
      outputSchema: envelopeSchema(daysOf(heartRateDaySchema)),
    },
    (i) => service.getHeartRate(i.startDate, i.endDate, i.includeSamples ?? false),
  );

  add(
    'hrv',
    'get_hrv',
    {
      title: 'Heart rate variability',
      description:
        'Overnight HRV per wake-up date (ms): last-night average, weekly average and baseline range when Garmin provides them.',
      inputSchema: rangeInput,
      outputSchema: envelopeSchema(daysOf(hrvNightSchema)),
    },
    (i) => service.getHrv(i.startDate, i.endDate),
  );

  add(
    'stress',
    'get_stress',
    {
      title: 'Stress',
      description:
        'Per-day average and max stress level (Garmin 0-100 scale) for an inclusive local date range. Optional intraday samples for single-day ranges.',
      inputSchema: sampledRangeInput,
      outputSchema: envelopeSchema(daysOf(stressDaySchema)),
    },
    (i) => service.getStress(i.startDate, i.endDate, i.includeSamples ?? false),
  );

  add(
    'steps',
    'get_steps',
    {
      title: 'Steps',
      description: 'Daily steps, distance (m) and step goal for an inclusive local date range, with totals.',
      inputSchema: rangeInput,
      outputSchema: envelopeSchema(daysOf(stepsDaySchema).extend({ totalSteps: z.number().nullable() })),
    },
    (i) => service.getSteps(i.startDate, i.endDate),
  );

  add(
    'weight',
    'get_weight',
    {
      title: 'Weight',
      description: 'Weight measurements (kg) with measurement dates, BMI and body fat when available.',
      inputSchema: rangeInput,
      outputSchema: envelopeSchema(
        z.object({ measurements: z.array(weightMeasurementSchema), statistics: derivedStatisticsSchema }),
      ),
    },
    (i) => service.getWeight(i.startDate, i.endDate),
  );

  add(
    'fitnessAge',
    'get_fitness_age',
    {
      title: 'Fitness age',
      description:
        'Garmin fitness age as of a local date (default today): fitness age, actual age, achievable and previous fitness age, and the contributing components (such as vigorous days and minutes, resting heart rate, BMI or body fat) with current and target values. Includes the change since the previous value.',
      inputSchema: z.object({ date: date.optional() }),
      outputSchema: envelopeSchema(
        fitnessAgeSchema
          .extend({
            derived: z.object({
              derived: z.literal(true),
              method: z.string(),
              changeSincePrevious: z.number().nullable(),
              yearsVersusActualAge: z.number().nullable(),
            }),
          })
          .nullable(),
      ),
    },
    (i) => service.getFitnessAge(i.date),
  );

  add(
    'vo2Max',
    'get_vo2_max',
    {
      title: 'VO2 max',
      description:
        'VO2 max estimates (ml/kg/min) per day for running/walking ("generic") and cycling, with the latest value and statistics. Garmin only updates VO2 max after qualifying activities, so days without an estimate are normal. Defaults to the last 30 days.',
      inputSchema: z.object({
        startDate: date.optional().describe('Inclusive start date; defaults to 29 days before endDate'),
        endDate: date.optional().describe('Inclusive end date; defaults to today'),
      }),
      outputSchema: envelopeSchema(daysOf(vo2MaxDaySchema).extend({ latest: vo2MaxDaySchema.nullable() })),
    },
    (i) => service.getVo2Max(i.startDate, i.endDate),
  );

  const derivedOf = <T extends z.ZodRawShape>(shape: T) =>
    z.object({ derived: z.literal(true).describe('Calculated by this server'), method: z.string(), ...shape });
  const nullableNumber = z.number().nullable();

  add(
    'heartRateZones',
    'get_heart_rate_zones',
    {
      title: 'Heart rate zones',
      description:
        'Configured heart rate zones 1-5 with lower and upper boundaries (bpm), per sport (the default set first), plus the resting, maximum and lactate threshold heart rate used and the calculation method. Use it to interpret time in zone or workout intensity.',
      inputSchema: z.object({}),
      outputSchema: envelopeSchema(z.object({ zoneSets: z.array(heartRateZoneSetSchema) })),
    },
    () => service.getHeartRateZones(),
  );

  add(
    'spo2',
    'get_spo2',
    {
      title: 'Blood oxygen (SpO2)',
      description:
        'Pulse Ox (SpO2, %) for one local date: daily average, lowest, latest reading, 7-day average, average during sleep, and hourly averages. Defaults to today. Needs Pulse Ox enabled on the device.',
      inputSchema: z.object({ date: date.optional() }),
      outputSchema: envelopeSchema(spo2DaySchema.nullable()),
    },
    (i) => service.getSpo2(i.date),
  );

  add(
    'hydration',
    'get_hydration',
    {
      title: 'Hydration',
      description:
        'Logged fluid intake per day (ml) with the daily goal, estimated sweat loss and intake during activities, for an inclusive local date range. Includes total intake and the number of days the goal was met. Only days with logged intake are returned.',
      inputSchema: rangeInput,
      outputSchema: envelopeSchema(
        daysOf(hydrationDaySchema).extend({ totalIntakeMl: nullableNumber, daysGoalMet: z.number() }),
      ),
    },
    (i) => service.getHydration(i.startDate, i.endDate),
  );

  add(
    'nutrition',
    'get_nutrition',
    {
      title: 'Nutrition',
      description:
        'Food logged in Garmin Connect for one local date: calories (kcal), carbs, protein and fat (g) for the day and per meal, the foods in each meal, the daily goals, calories remaining and the calorie share of each macro. Defaults to today.',
      inputSchema: z.object({ date: date.optional() }),
      outputSchema: envelopeSchema(
        nutritionDaySchema
          .extend({
            derived: derivedOf({
              caloriesRemaining: nullableNumber,
              macroCaloriesPercent: z.object({ carbs: nullableNumber, protein: nullableNumber, fat: nullableNumber }),
            }),
          })
          .nullable(),
      ),
    },
    (i) => service.getNutrition(i.date),
  );

  add(
    'menstrualCycle',
    'get_menstrual_cycle',
    {
      title: 'Menstrual cycle',
      description:
        'Cycle tracking summary for one local date (default today): cycle start, day in cycle, predicted cycle and period length, fertile window, luteal phase start and predicted ovulation, plus an estimated phase, whether the date is in the fertile window, and the next period date. Pregnancy details when a pregnancy is tracked.',
      inputSchema: z.object({ date: date.optional() }),
      outputSchema: envelopeSchema(
        menstrualCycleSchema
          .extend({
            derived: derivedOf({
              phase: z.enum(['menstrual', 'follicular', 'luteal']).nullable(),
              inFertileWindow: z.boolean().nullable(),
              nextPeriodDate: z.string().nullable(),
              daysUntilNextPeriod: nullableNumber,
            }),
          })
          .nullable(),
      ),
    },
    (i) => service.getMenstrualCycle(i.date),
  );

  add(
    'wellnessActivities',
    'get_wellness_activities',
    {
      title: 'Wellness sessions',
      description:
        'Wellness sessions such as Health Snapshot or breathwork in an inclusive local date range (default the last 7 days): type, start and end time, duration (s), min/max/average readings (heart rate, stress, respiration, SpO2, HRV) and time in heart rate zones.',
      inputSchema: z.object({
        startDate: date.optional().describe('Inclusive start date; defaults to 6 days before endDate'),
        endDate: date.optional().describe('Inclusive end date; defaults to today'),
      }),
      outputSchema: envelopeSchema(z.object({ activities: z.array(wellnessActivitySchema), count: z.number() })),
    },
    (i) => service.getWellnessActivities(i.startDate, i.endDate),
  );

  add(
    'weightGoal',
    'get_weight_goal',
    {
      title: 'Weight goal',
      description:
        'The weight goal (kg) effective on a local date (default today), with its start and end dates and target range when set, plus the latest weigh-in from the 30 days before and the difference from the goal.',
      inputSchema: z.object({ date: date.optional() }),
      outputSchema: envelopeSchema(
        weightGoalSchema
          .extend({
            derived: derivedOf({
              latestWeightKg: nullableNumber,
              latestWeightDate: z.string().nullable(),
              differenceFromGoalKg: nullableNumber.describe('Latest weight minus goal; positive = above the goal'),
            }),
          })
          .nullable(),
      ),
    },
    (i) => service.getWeightGoal(i.date),
  );

  add(
    'userSettings',
    'get_user_settings',
    {
      title: 'User settings',
      description:
        'Garmin account preferences: measurement system, locale, time zone, first day of the week, time and date format, hydration and glucose units, wheelchair mode, and preferred training days. Use it to present values in the units the user prefers. Never includes names or ids.',
      inputSchema: z.object({}),
      outputSchema: envelopeSchema(userSettingsSchema.nullable()),
    },
    () => service.getUserSettings(),
  );

  add(
    'activities',
    'get_activities',
    {
      title: 'Activities',
      description:
        'Recorded activities in an inclusive local date range, newest first: normalized type, start time, duration (s), distance (m), calories and heart rate. Paginated: pass nextCursor to continue.',
      inputSchema: z.object({
        startDate: date,
        endDate: date,
        activityType: z.string().max(64).optional().describe('Filter, e.g. running, strength_training, cycling'),
        cursor: z.string().max(512).optional().describe('nextCursor from a previous call with the same filters'),
        limit: z
          .number()
          .int()
          .min(1)
          .max(ACTIVITY_LIMIT_MAX)
          .optional()
          .describe(`Page size, max ${ACTIVITY_LIMIT_MAX}`),
      }),
      outputSchema: envelopeSchema(
        z.object({
          activities: z.array(activitySchema),
          pagination: z.object({
            offset: z.number(),
            limit: z.number(),
            returned: z.number(),
            total: z.number().nullable(),
            hasMore: z.boolean(),
            nextCursor: z.string().nullable(),
          }),
        }),
      ),
    },
    (i) => service.getActivities(i),
  );

  add(
    'activityDetails',
    'get_activity_details',
    {
      title: 'Activity details',
      description:
        'Detailed metrics for one activity of the configured account by id (from get_activities). GPS tracks are not included.',
      inputSchema: z.object({ activityId: z.string().min(1).max(64) }),
      outputSchema: envelopeSchema(activityDetailsSchema),
    },
    (i) => service.getActivityDetails(i.activityId),
  );

  return registered;
}
