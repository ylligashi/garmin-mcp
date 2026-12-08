import { describe, expect, it } from 'vitest';
import {
  addDays,
  daysInRange,
  eachDate,
  isValidIsoDate,
  isValidTimeZone,
  localDate,
  rangeToInstants,
  resolveDate,
  resolveRange,
  startOfLocalDay,
} from '../../src/utils/dates.js';
import { AppError } from '../../src/utils/errors.js';

const now = new Date('2026-12-01T12:00:00Z');
const opts = { timeZone: 'Europe/Oslo', maxDays: 90, now };

describe('date parsing', () => {
  it('accepts valid ISO dates and rejects impossible ones', () => {
    expect(isValidIsoDate('2026-02-28')).toBe(true);
    expect(isValidIsoDate('2028-02-29')).toBe(true);
    expect(isValidIsoDate('2026-02-29')).toBe(false);
    expect(isValidIsoDate('2026-13-01')).toBe(false);
    expect(isValidIsoDate('2026-1-01')).toBe(false);
    expect(isValidIsoDate('2026-01-01T00:00:00Z')).toBe(false);
    expect(isValidIsoDate('')).toBe(false);
  });

  it('validates IANA time zones', () => {
    expect(isValidTimeZone('Europe/Oslo')).toBe(true);
    expect(isValidTimeZone('America/New_York')).toBe(true);
    expect(isValidTimeZone('Mars/Olympus')).toBe(false);
    expect(isValidTimeZone('')).toBe(false);
  });

  it('does calendar arithmetic across month and year boundaries', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
    expect(daysInRange({ startDate: '2026-01-01', endDate: '2026-01-01' })).toBe(1);
    expect(eachDate({ startDate: '2026-12-30', endDate: '2027-01-02' })).toEqual([
      '2026-12-30',
      '2026-12-31',
      '2027-01-01',
      '2027-01-02',
    ]);
  });
});

describe('time zones and DST', () => {
  it('computes local date of an instant', () => {
    expect(localDate(new Date('2026-12-01T23:30:00Z'), 'Europe/Oslo')).toBe('2026-12-02');
    expect(localDate(new Date('2026-12-01T23:30:00Z'), 'UTC')).toBe('2026-12-01');
    expect(localDate(new Date('2026-12-01T03:00:00Z'), 'America/Los_Angeles')).toBe('2026-11-30');
  });

  it('finds local midnight in winter and summer', () => {
    expect(startOfLocalDay('2026-12-01', 'Europe/Oslo').toISOString()).toBe('2026-11-30T23:00:00.000Z');
    expect(startOfLocalDay('2026-07-01', 'Europe/Oslo').toISOString()).toBe('2026-06-30T22:00:00.000Z');
  });

  it('handles the spring-forward day (23 hours)', () => {
    const { start, end } = rangeToInstants({ startDate: '2026-03-29', endDate: '2026-03-29' }, 'Europe/Oslo');
    expect(start.toISOString()).toBe('2026-03-28T23:00:00.000Z');
    expect((end.getTime() - start.getTime()) / 3_600_000).toBe(23);
  });

  it('handles the fall-back day (25 hours)', () => {
    const { start, end } = rangeToInstants({ startDate: '2026-10-25', endDate: '2026-10-25' }, 'Europe/Oslo');
    expect(start.toISOString()).toBe('2026-10-24T22:00:00.000Z');
    expect((end.getTime() - start.getTime()) / 3_600_000).toBe(25);
  });

  it('handles zones with a DST transition at midnight', () => {
    // America/Santiago springs forward at 00:00 local; midnight does not exist on 2026-09-06.
    const start = startOfLocalDay('2026-09-06', 'America/Santiago');
    expect(localDate(start, 'America/Santiago')).toBe('2026-09-06');
  });
});

describe('range resolution', () => {
  it('defaults to today in the configured zone', () => {
    expect(resolveDate(undefined, { timeZone: 'Europe/Oslo', now })).toBe('2026-12-01');
    expect(resolveRange(undefined, undefined, opts)).toEqual({ startDate: '2026-12-01', endDate: '2026-12-01' });
  });

  it('defaults start to end when only end is given', () => {
    expect(resolveRange(undefined, '2026-11-20', opts)).toEqual({ startDate: '2026-11-20', endDate: '2026-11-20' });
  });

  it('defaults end to today when only start is given', () => {
    expect(resolveRange('2026-11-25', undefined, opts)).toEqual({ startDate: '2026-11-25', endDate: '2026-12-01' });
  });

  it('rejects reversed, future, invalid and excessive ranges', () => {
    expect(() => resolveRange('2026-11-10', '2026-11-01', opts)).toThrow(/after endDate/);
    expect(() => resolveRange(undefined, '2026-12-02', opts)).toThrow(/future/);
    expect(() => resolveRange('2026-02-30', undefined, opts)).toThrow(AppError);
    expect(() => resolveRange('2026-01-01', '2026-12-01', opts)).toThrow(/exceeds the maximum of 90/);
    expect(() => resolveDate('2026-12-02', { timeZone: 'Europe/Oslo', now })).toThrow(/future/);
  });

  it('accepts exactly the maximum range', () => {
    const r = resolveRange('2026-09-03', '2026-12-01', opts);
    expect(daysInRange(r)).toBe(90);
  });
});
