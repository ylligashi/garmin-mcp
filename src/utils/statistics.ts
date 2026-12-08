/**
 * Deterministic descriptive statistics. Missing values (null/undefined/NaN)
 * are excluded from both numerator and denominator; `count` reports how many
 * values contributed and `missing` how many were excluded.
 */
export interface SummaryStatistics {
  count: number;
  missing: number;
  mean: number | null;
  min: number | null;
  max: number | null;
}

export function summarize(values: ReadonlyArray<number | null | undefined>, decimals = 1): SummaryStatistics {
  const present = values.filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
  if (present.length === 0) {
    return { count: 0, missing: values.length, mean: null, min: null, max: null };
  }
  const total = present.reduce((a, b) => a + b, 0);
  return {
    count: present.length,
    missing: values.length - present.length,
    mean: round(total / present.length, decimals),
    min: Math.min(...present),
    max: Math.max(...present),
  };
}

export function sum(values: ReadonlyArray<number | null | undefined>): number | null {
  const present = values.filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
  return present.length === 0 ? null : present.reduce((a, b) => a + b, 0);
}

export function round(value: number, decimals: number): number {
  const f = 10 ** decimals;
  return Math.round(value * f) / f;
}
