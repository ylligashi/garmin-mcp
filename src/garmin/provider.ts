import type { DateRange } from '../utils/dates.js';
import type {
  Activity,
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

export interface DayQuery {
  range: DateRange;
  /** IANA zone used to interpret local dates. */
  timeZone: string;
  /** Request intraday samples. Only honoured for single-day ranges. */
  includeSamples?: boolean;
  signal?: AbortSignal;
}

export interface ActivityQuery {
  range: DateRange;
  timeZone: string;
  activityType?: string;
  offset: number;
  limit: number;
  signal?: AbortSignal;
}

export interface ActivityPage {
  items: Activity[];
  /** Total matching activities if the provider knows it, otherwise null. */
  total: number | null;
  hasMore: boolean;
}

/**
 * Source of Garmin health data for a single configured account.
 *
 * Contract:
 * - Methods return only days for which data exists; absent days are omitted.
 * - Values that are unavailable are null, never zero.
 * - Methods for metrics not listed in `capabilities` throw NOT_SUPPORTED.
 * - Implementations must not log payloads, tokens or personal identifiers.
 */
export interface GarminProvider {
  /** Short identifier reported as the response `source`, e.g. "garmin" or "mock". */
  readonly id: string;
  /** True when data is synthetic and must never be presented as real. */
  readonly synthetic: boolean;
  readonly capabilities: ReadonlySet<Metric>;

  getDailySummaries(query: DayQuery): Promise<DailySummary[]>;
  getSleep(query: DayQuery): Promise<Sleep[]>;
  getBodyBattery(query: DayQuery): Promise<BodyBattery[]>;
  getHeartRate(query: DayQuery): Promise<HeartRateDay[]>;
  getHrv(query: DayQuery): Promise<HrvNight[]>;
  getStress(query: DayQuery): Promise<StressDay[]>;
  getSteps(query: DayQuery): Promise<StepsDay[]>;
  getWeight(query: DayQuery): Promise<WeightMeasurement[]>;
  /** Latest fitness age on or before `date`, or null if none exists. */
  getFitnessAge(date: string, options?: { signal?: AbortSignal }): Promise<FitnessAge | null>;
  getVo2Max(query: DayQuery): Promise<Vo2MaxDay[]>;
  /** Configured heart rate zones, one set per sport (the default set first). */
  getHeartRateZones(options?: { signal?: AbortSignal }): Promise<HeartRateZoneSet[]>;
  getSpo2(date: string, options?: { signal?: AbortSignal }): Promise<Spo2Day | null>;
  getHydration(query: DayQuery): Promise<HydrationDay[]>;
  getNutrition(date: string, options?: { signal?: AbortSignal }): Promise<NutritionDay | null>;
  getMenstrualCycle(date: string, options?: { signal?: AbortSignal }): Promise<MenstrualCycle | null>;
  getWellnessActivities(query: DayQuery): Promise<WellnessActivity[]>;
  /** The weight goal effective on `date`, or null if none is set. */
  getWeightGoal(date: string, options?: { signal?: AbortSignal }): Promise<WeightGoal | null>;
  getUserSettings(options?: { signal?: AbortSignal }): Promise<UserSettings | null>;
  listActivities(query: ActivityQuery): Promise<ActivityPage>;
  /** Returns null if the activity does not exist for the configured account. */
  getActivityDetails(activityId: string, options?: { signal?: AbortSignal }): Promise<ActivityDetails | null>;
}
