import { z } from 'zod';

export const envelopeBaseShape = {
  source: z.string().describe('Data provider: "garmin" for real data, "mock" for synthetic data'),
  synthetic: z.boolean().describe('True when data is synthetic test data and not real health data'),
  timezone: z.string().describe('IANA zone used for local dates'),
  period: z.object({ startDate: z.string(), endDate: z.string() }),
  fetchedAt: z.string().describe('When the data was retrieved from the provider (UTC)'),
  missingMetrics: z.array(z.string()).describe('Metrics that were requested but unavailable'),
  warnings: z.array(z.string()),
  partial: z.boolean().describe('True when some requested days or items had no data'),
  coverage: z
    .object({ requestedDays: z.number(), daysWithData: z.number() })
    .optional()
    .describe('How many requested days returned data'),
};

export function envelopeSchema<T extends z.ZodType>(data: T) {
  return z.object({ ...envelopeBaseShape, data });
}

export interface Envelope<T> {
  source: string;
  synthetic: boolean;
  timezone: string;
  period: { startDate: string; endDate: string };
  fetchedAt: string;
  data: T;
  missingMetrics: string[];
  warnings: string[];
  partial: boolean;
  coverage?: { requestedDays: number; daysWithData: number };
}

/** Field names that are null/undefined in every record (excluding identity fields). */
export function fieldsMissingEverywhere(
  records: ReadonlyArray<Record<string, unknown>>,
  fields: readonly string[],
): string[] {
  if (records.length === 0) return [...fields];
  return fields.filter((f) => records.every((r) => r[f] === null || r[f] === undefined));
}
