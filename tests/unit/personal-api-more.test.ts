import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import {
  HEART_RATE_ZONES_PATH,
  HYDRATION_PATH,
  MENSTRUAL_CYCLE_PATH,
  NUTRITION_PATH,
  PersonalApiProvider,
  SPO2_PATH,
  TOKEN_PATH,
  USER_SETTINGS_PATH,
  WEIGHT_GOAL_PATH,
  WEIGHT_PATH,
  WELLNESS_ACTIVITY_PATH,
} from '../../src/garmin/personal-api.js';
import {
  heartRateZoneSetSchema,
  hydrationDaySchema,
  menstrualCycleSchema,
  nutritionDaySchema,
  spo2DaySchema,
  userSettingsSchema,
  weightGoalSchema,
  wellnessActivitySchema,
} from '../../src/garmin/types.js';
import { FIXED_NOW, makeService } from '../helpers.js';

const NOW = FIXED_NOW.getTime();

function fixture(name: string): unknown {
  return JSON.parse(readFileSync(new URL(`../fixtures/personal-api/${name}.json`, import.meta.url), 'utf8'));
}

const b64url = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
const TOKEN = `${b64url({ alg: 'none' })}.${b64url({ exp: NOW / 1000 + 86_400 })}.sig`;
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const notFound = () => new Response('{}', { status: 404, headers: { 'content-type': 'application/json' } });

function provider(routes: Record<string, (url: URL) => Response>) {
  const urls: URL[] = [];
  const fetchImpl = vi.fn((input: string | URL | Request) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.pathname === TOKEN_PATH) return Promise.resolve(new Response(TOKEN));
    urls.push(url);
    const prefix = Object.keys(routes).find((p) => url.pathname.startsWith(p));
    return Promise.resolve(prefix ? routes[prefix]!(url) : notFound());
  }) as unknown as typeof fetch;
  const p = new PersonalApiProvider({
    apiKey: 'synthetic-test-key',
    http: { fetch: fetchImpl, sleep: async () => undefined, random: () => 0, maxRetries: 0 },
    now: () => NOW,
  });
  return { p, urls };
}

describe('Personal API heart rate zones', () => {
  it('maps zone floors to ranges, default sport first, skipping sets without zones', async () => {
    const { p, urls } = provider({ [HEART_RATE_ZONES_PATH]: () => json(fixture('heart-rate-zones')) });
    const sets = await p.getHeartRateZones();
    expect(urls[0]!.pathname).toBe(HEART_RATE_ZONES_PATH);
    expect(sets.map((s) => s.sport)).toEqual(['default', 'cycling']);
    for (const s of sets) heartRateZoneSetSchema.parse(s);
    expect(sets[0]).toMatchObject({
      trainingMethod: 'lactate_threshold',
      restingHeartRateBpm: 50,
      maxHeartRateBpm: 190,
      lactateThresholdBpm: 165,
    });
    // Zone 3 has no floor, so zone 2 runs up to zone 4 and the top zone ends at max HR.
    expect(sets[0]!.zones).toEqual([
      { zone: 1, lowBpm: 95, highBpm: 114 },
      { zone: 2, lowBpm: 114, highBpm: 152 },
      { zone: 4, lowBpm: 152, highBpm: 171 },
      { zone: 5, lowBpm: 171, highBpm: 190 },
    ]);
    expect(sets[1]!.lactateThresholdBpm).toBeNull();
  });

  it('accepts a single object and rejects a scalar body', async () => {
    const one = (fixture('heart-rate-zones') as object[])[1];
    expect(await provider({ [HEART_RATE_ZONES_PATH]: () => json(one) }).p.getHeartRateZones()).toHaveLength(1);
    await expect(provider({ [HEART_RATE_ZONES_PATH]: () => json('oops') }).p.getHeartRateZones()).rejects.toMatchObject(
      { code: 'UPSTREAM_INVALID_RESPONSE' },
    );
  });
});

describe('Personal API SpO2', () => {
  it('maps the summary and hourly averages, dropping invalid samples', async () => {
    const { p, urls } = provider({ [SPO2_PATH]: () => json(fixture('spo2')) });
    const day = await p.getSpo2('2026-12-01');
    expect(urls[0]!.pathname).toBe(`${SPO2_PATH}/2026-12-01`);
    expect(spo2DaySchema.parse(day)).toEqual(day);
    expect(day).toMatchObject({
      date: '2026-12-01',
      averagePercent: 95,
      lowestPercent: 89,
      latestPercent: 96,
      latestTime: '2026-12-01T09:00:00.000Z',
      sevenDayAveragePercent: 95.4,
      sleepAveragePercent: 94,
    });
    expect(day!.hourly.map((h) => h.value)).toEqual([94, 93, 96]);
    expect(day!.hourly[0]!.timestamp).toBe('2026-12-01T00:00:00.000Z');
  });

  it('returns null for an empty day or a 404', async () => {
    expect(await provider({ [SPO2_PATH]: () => json({ averageSpO2: null }) }).p.getSpo2('2026-12-01')).toBeNull();
    expect(await provider({}).p.getSpo2('2026-12-01')).toBeNull();
  });
});

describe('Personal API hydration', () => {
  it('keeps logged days only and totals intake in the service', async () => {
    const { p, urls } = provider({ [HYDRATION_PATH]: () => json(fixture('hydration')) });
    const days = await p.getHydration({ range: { startDate: '2026-11-28', endDate: '2026-12-01' }, timeZone: 'UTC' });
    expect(urls[0]!.pathname).toBe(`${HYDRATION_PATH}/2026-11-28/2026-12-01`);
    expect(days.map((d) => d.date)).toEqual(['2026-11-28', '2026-11-30', '2026-12-01']);
    for (const d of days) hydrationDaySchema.parse(d);
    expect(days[0]).toMatchObject({ intakeMl: 1800, goalMl: 2500, sweatLossMl: 400, activityIntakeMl: null });

    const result = await makeService(p).getHydration('2026-11-28', '2026-12-01');
    expect(result.data).toMatchObject({ totalIntakeMl: 7000, daysGoalMet: 2 });
    expect(result.coverage).toMatchObject({ requestedDays: 4, daysWithData: 3 });
  });
});

describe('Personal API nutrition', () => {
  it('maps totals, goals and meals in display order, skipping empty meals and bad foods', async () => {
    const { p, urls } = provider({ [NUTRITION_PATH]: () => json(fixture('nutrition')) });
    const day = await p.getNutrition('2026-12-01');
    expect(urls[0]!.pathname).toBe(`${NUTRITION_PATH}/2026-12-01`);
    expect(nutritionDaySchema.parse(day)).toEqual(day);
    expect(day!.totals).toEqual({ calories: 1850, carbsGrams: 210, proteinGrams: 120, fatGrams: 60 });
    expect(day!.goals).toMatchObject({ calories: 2200, adjustedCalories: 2500 });
    expect(day!.meals.map((m) => m.name)).toEqual(['Breakfast', 'Dinner']);
    expect(day!.meals[0]!.foods).toEqual([
      {
        name: 'Synthetic oats',
        brand: 'Test Brand',
        servings: 1,
        servingUnit: 'bowl',
        calories: 300,
        carbsGrams: 50,
        proteinGrams: 10,
        fatGrams: 6,
      },
    ]);
    expect(day!.meals[1]!.foods[0]!.brand).toBeNull();
  });

  it('derives remaining calories and macro shares in the service', async () => {
    const { p } = provider({ [NUTRITION_PATH]: () => json(fixture('nutrition')) });
    const result = await makeService(p).getNutrition('2026-12-01');
    expect(result.data?.derived).toMatchObject({ caloriesRemaining: 650 });
    const pct = result.data!.derived.macroCaloriesPercent;
    expect(pct.carbs! + pct.protein! + pct.fat!).toBeCloseTo(100, 0);
  });

  it('returns null when nothing was logged', async () => {
    const empty = { dailyNutritionContent: { calories: 0 }, mealDetails: [] };
    expect(await provider({ [NUTRITION_PATH]: () => json(empty) }).p.getNutrition('2026-12-01')).toBeNull();
  });
});

describe('Personal API menstrual cycle', () => {
  it('maps the cycle summary and derives phase, fertile window and next period', async () => {
    const { p, urls } = provider({ [MENSTRUAL_CYCLE_PATH]: () => json(fixture('menstrual-cycle')) });
    const cycle = await p.getMenstrualCycle('2026-12-01');
    expect(urls[0]!.pathname).toBe(`${MENSTRUAL_CYCLE_PATH}/2026-12-01`);
    expect(menstrualCycleSchema.parse(cycle)).toEqual(cycle);
    expect(cycle).toMatchObject({
      cycleStartDate: '2026-11-20',
      dayInCycle: 12,
      predictedOvulationDate: '2026-12-03',
      cycleType: 'regular',
      currentPhaseId: 2,
    });

    const result = await makeService(p).getMenstrualCycle('2026-12-01');
    expect(result.data?.derived).toMatchObject({
      phase: 'follicular',
      inFertileWindow: true,
      nextPeriodDate: '2026-12-18',
      daysUntilNextPeriod: 17,
    });
  });

  it('returns null when cycle tracking is not set up', async () => {
    expect(await provider({ [MENSTRUAL_CYCLE_PATH]: () => json({}) }).p.getMenstrualCycle('2026-12-01')).toBeNull();
  });
});

describe('Personal API wellness activities', () => {
  it('maps sessions sorted by start, with metrics and zones', async () => {
    const { p, urls } = provider({ [WELLNESS_ACTIVITY_PATH]: () => json(fixture('wellness-activities')) });
    const acts = await p.getWellnessActivities({
      range: { startDate: '2026-11-28', endDate: '2026-11-30' },
      timeZone: 'UTC',
    });
    expect(urls[0]!.pathname).toBe(`${WELLNESS_ACTIVITY_PATH}/2026-11-28/2026-11-30`);
    for (const a of acts) wellnessActivitySchema.parse(a);
    expect(acts.map((a) => a.date)).toEqual(['2026-11-28', '2026-11-30']);
    expect(acts[0]).toMatchObject({
      type: null,
      name: null,
      startTime: '2026-11-28T20:30:00.000Z',
      durationSeconds: null,
    });
    expect(acts[1]).toMatchObject({
      id: '00000000-0000-4000-8000-000000000002',
      type: 'health_snapshot',
      durationSeconds: 120,
      heartRateZones: [{ zone: 1, seconds: 90, lowBpm: 95 }],
    });
    expect(acts[1]!.metrics).toEqual([
      { type: 'heart_rate', min: 55, max: 64, average: 58 },
      { type: 'rmssd_hrv', min: null, max: null, average: 42 },
    ]);
  });
});

describe('Personal API weight goal', () => {
  it('picks the weight goal effective on the date and compares it to the latest weigh-in', async () => {
    const { p, urls } = provider({
      [WEIGHT_GOAL_PATH]: () => json(fixture('weight-goal')),
      [WEIGHT_PATH]: () => json(fixture('weight')),
    });
    const goal = await p.getWeightGoal('2026-12-01');
    expect(urls[0]!.pathname).toBe(`${WEIGHT_GOAL_PATH}/2026-12-01/2026-12-01`);
    expect(weightGoalSchema.parse(goal)).toEqual(goal);
    expect(goal).toMatchObject({
      goalKg: 74,
      goalName: 'Summer goal',
      goalStartDate: '2026-07-01',
      goalEndDate: null,
      rangeLowKg: 72.5,
      rangeHighKg: 75.5,
    });

    const result = await makeService(p).getWeightGoal('2026-12-01');
    expect(result.data?.derived).toMatchObject({
      latestWeightKg: 70.2,
      latestWeightDate: '2026-12-01',
      differenceFromGoalKg: -3.8,
    });
  });

  it('returns null without any weight goal', async () => {
    const steps = { userGoals: [{ userGoalType: 'STEPS', goalValue: 10000 }] };
    expect(await provider({ [WEIGHT_GOAL_PATH]: () => json(steps) }).p.getWeightGoal('2026-12-01')).toBeNull();
  });
});

describe('Personal API user settings', () => {
  it('maps preferences and never exposes the display name or ids', async () => {
    const { p, urls } = provider({ [USER_SETTINGS_PATH]: () => json(fixture('user-settings')) });
    const s = await p.getUserSettings();
    expect(urls[0]!.pathname).toBe(USER_SETTINGS_PATH);
    expect(userSettingsSchema.parse(s)).toEqual(s);
    expect(s).toEqual({
      measurementSystem: 'metric',
      locale: 'en',
      timeZone: 'Europe/Berlin',
      firstDayOfWeek: 'monday',
      timeFormat: 'time_twenty_four_hr',
      dateFormat: 'dmyyyy',
      numberFormat: 'decimal_period',
      hydrationUnit: 'milliliter',
      glucoseUnit: 'mmol_per_l',
      wheelchairMode: false,
      trainingDays: ['monday', 'wednesday', 'friday'],
      longTrainingDays: ['saturday'],
    });
    expect(JSON.stringify(s)).not.toContain('synthetic-user');
  });
});
