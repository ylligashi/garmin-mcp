import { AppError } from './errors.js';

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DAY_MS = 86_400_000;

export interface DateRange {
  /** Inclusive local start date, YYYY-MM-DD. */
  startDate: string;
  /** Inclusive local end date, YYYY-MM-DD. */
  endDate: string;
}

export function isValidTimeZone(timeZone: string): boolean {
  if (!timeZone) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone }).resolvedOptions();
    return true;
  } catch {
    return false;
  }
}

/** Strictly parses YYYY-MM-DD and rejects impossible dates such as 2026-02-30. */
export function isValidIsoDate(value: string): boolean {
  const m = ISO_DATE.exec(value);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const date = new Date(Date.UTC(y, mo - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === mo - 1 && date.getUTCDate() === d;
}

function toUtcMidnight(isoDate: string): number {
  const [y, m, d] = isoDate.split('-').map(Number) as [number, number, number];
  return Date.UTC(y, m - 1, d);
}

function fromUtcMidnight(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

export function addDays(isoDate: string, days: number): string {
  return fromUtcMidnight(toUtcMidnight(isoDate) + days * DAY_MS);
}

/** Number of calendar days in an inclusive range. */
export function daysInRange(range: DateRange): number {
  return Math.round((toUtcMidnight(range.endDate) - toUtcMidnight(range.startDate)) / DAY_MS) + 1;
}

export function eachDate(range: DateRange): string[] {
  const out: string[] = [];
  for (let d = range.startDate; d <= range.endDate; d = addDays(d, 1)) out.push(d);
  return out;
}

/** Local calendar date of an instant in the given IANA zone. */
export function localDate(instant: Date, timeZone: string): string {
  // en-CA formats as YYYY-MM-DD.
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(instant);
}

/** Local wall-clock time (HH:MM, 24-hour) of an ISO instant, or null when absent or invalid. */
export function localClock(iso: string | null, timeZone: string): string | null {
  if (iso === null) return null;
  const instant = new Date(iso);
  if (Number.isNaN(instant.getTime())) return null;
  return new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(
    instant,
  );
}

/** Minutes from local midnight for an HH:MM clock time; times from noon on are negative (before midnight). */
export function minutesFromMidnight(clock: string | null, wrapAfterNoon: boolean): number | null {
  if (clock === null) return null;
  const [h, m] = clock.split(':').map(Number);
  if (h === undefined || m === undefined || Number.isNaN(h) || Number.isNaN(m)) return null;
  const minutes = h * 60 + m;
  return wrapAfterNoon && minutes >= 12 * 60 ? minutes - 24 * 60 : minutes;
}

/** Offset of the zone from UTC at the given instant, in milliseconds. */
export function zoneOffsetMs(instant: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(new Date(instant));
  const get = (type: string): number => Number(parts.find((p) => p.type === type)?.value);
  const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
  return asUtc - (instant - (instant % 1000));
}

/**
 * UTC instant of local midnight at the start of the given date. DST-safe:
 * the offset is re-evaluated at the candidate instant.
 */
export function startOfLocalDay(isoDate: string, timeZone: string): Date {
  const wall = toUtcMidnight(isoDate);
  const first = wall - zoneOffsetMs(wall, timeZone);
  const second = wall - zoneOffsetMs(first, timeZone);
  const third = wall - zoneOffsetMs(second, timeZone);
  // When local midnight falls in a DST gap (e.g. America/Santiago), one
  // candidate lands on the previous day; keep the earliest that is on the date.
  const onDate = [first, second, third].filter((c) => localDate(new Date(c), timeZone) === isoDate);
  return new Date(onDate.length > 0 ? Math.min(...onDate) : Math.max(first, second, third));
}

/** Half-open UTC interval [start, end) covering an inclusive local date range. */
export function rangeToInstants(range: DateRange, timeZone: string): { start: Date; end: Date } {
  return {
    start: startOfLocalDay(range.startDate, timeZone),
    end: startOfLocalDay(addDays(range.endDate, 1), timeZone),
  };
}

export interface ResolveRangeOptions {
  timeZone: string;
  maxDays: number;
  now: Date;
}

export function assertIsoDate(value: string, field: string): void {
  if (!isValidIsoDate(value)) {
    throw new AppError('INVALID_INPUT', `${field} must be a valid date in YYYY-MM-DD format.`);
  }
}

/** Resolves an optional single date, defaulting to today in the configured zone. */
export function resolveDate(date: string | undefined, options: Omit<ResolveRangeOptions, 'maxDays'>): string {
  const today = localDate(options.now, options.timeZone);
  if (date === undefined) return today;
  assertIsoDate(date, 'date');
  if (date > today) throw new AppError('INVALID_INPUT', `date ${date} is in the future (today is ${today}).`);
  return date;
}

/**
 * Resolves optional start/end dates into a validated inclusive range.
 * Defaults: end = today; start = end when omitted. Rejects reversed,
 * future and excessive ranges instead of silently truncating.
 */
export function resolveRange(
  startDate: string | undefined,
  endDate: string | undefined,
  options: ResolveRangeOptions,
): DateRange {
  const today = localDate(options.now, options.timeZone);
  if (startDate !== undefined) assertIsoDate(startDate, 'startDate');
  if (endDate !== undefined) assertIsoDate(endDate, 'endDate');
  const end = endDate ?? today;
  const start = startDate ?? end;
  if (start > end) throw new AppError('INVALID_INPUT', `startDate ${start} is after endDate ${end}.`);
  if (end > today) throw new AppError('INVALID_INPUT', `endDate ${end} is in the future (today is ${today}).`);
  const range = { startDate: start, endDate: end };
  const days = daysInRange(range);
  if (days > options.maxDays) {
    throw new AppError(
      'INVALID_INPUT',
      `Range of ${days} days exceeds the maximum of ${options.maxDays} days. Narrow the range or split it into several requests.`,
    );
  }
  return range;
}
