# Tools

Every tool shares these properties:

- It is read-only (`readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`).
- Dates are `YYYY-MM-DD`, interpreted in the server's `TZ`. Ranges are inclusive and future dates are rejected.
- Ranges longer than `MAX_RANGE_DAYS` (default 90) are rejected rather than truncated.

| Tool                   | Input                                                               | Notes                                                                                                                                                                                                                              |
| ---------------------- | ------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `get_daily_summary`    | `date?`                                                             | Steps, distance, calories, resting/min/max HR, stress, Body Battery range, sleep duration, intensity minutes.                                                                                                                      |
| `get_sleep`            | `date?` (wake-up date)                                              | Duration, stages, sleep score.                                                                                                                                                                                                     |
| `get_sleep_patterns`   | `startDate?`, `endDate?` (wake-up dates; default the last 7 nights) | Per night duration, stages, score, local bedtime and wake time; averages, including bedtime and wake time as minutes from midnight.                                                                                                |
| `get_weekly_summary`   | `endDate?`                                                          | 7 days of steps, distance, active calories, intensity minutes, resting HR, stress, Body Battery and sleep, with totals, averages and a comparison with the 28 days before. Sleep comes from the sleep data, not the daily summary. |
| `get_body_battery`     | `date?`, `includeSamples?`                                          | Charged, drained, highest, lowest (0–100).                                                                                                                                                                                         |
| `get_heart_rate`       | `startDate?`, `endDate?`, `includeSamples?`                         | Daily resting/avg/min/max. Samples only for a single day.                                                                                                                                                                          |
| `get_hrv`              | `startDate?`, `endDate?`                                            | Nightly average, weekly average, baseline, status.                                                                                                                                                                                 |
| `get_stress`           | `startDate?`, `endDate?`, `includeSamples?`                         | Average and max (0–100). Samples only for a single day.                                                                                                                                                                            |
| `get_steps`            | `startDate?`, `endDate?`                                            | Steps, distance, goal, and a range total.                                                                                                                                                                                          |
| `get_weight`           | `startDate?`, `endDate?`                                            | Measurements (kg, BMI, body fat %) and derived statistics.                                                                                                                                                                         |
| `get_fitness_age`      | `date?`                                                             | Fitness age, actual, achievable and previous fitness age, contributing components with targets, and the change since the previous value.                                                                                           |
| `get_vo2_max`          | `startDate?`, `endDate?` (default the last 30 days)                 | VO2 max per day for running/walking (`generic`) and cycling, with the latest value. Days without an estimate are normal.                                                                                                           |
| `get_activities`       | `startDate`, `endDate`, `activityType?`, `cursor?`, `limit?` (1–50) | Newest first, paginated via `nextCursor`.                                                                                                                                                                                          |
| `get_activity_details` | `activityId`                                                        | Elevation, speeds, training effect, laps (laps are `null` with the Garmin Personal API).                                                                                                                                           |

## Response envelope

```jsonc
{
  "source": "mock", // provider id
  "synthetic": true, // true = not real data
  "timezone": "Europe/Oslo",
  "period": { "startDate": "2026-11-24", "endDate": "2026-11-30" },
  "fetchedAt": "2026-12-01T12:00:00.000Z",
  "coverage": { "requestedDays": 7, "daysWithData": 6 },
  "partial": true, // some days or fields are missing
  "missingMetrics": ["sleepScore"],
  "warnings": ["..."],
  "data": {/* tool-specific */},
}
```

Range tools include `statistics: { derived: true, method, values }`. Each value is computed only over days that have data (`count`, `missing`, `mean`, `min`, `max`).

## Errors

Errors come back as `isError: true` with JSON `{"error": {"code", "message", "retryable", "retryAfterSeconds?"}}`. The possible codes are:

- `INVALID_INPUT`
- `NOT_FOUND`
- `NOT_SUPPORTED`
- `UPSTREAM_AUTH`
- `UPSTREAM_RATE_LIMITED`
- `UPSTREAM_UNAVAILABLE`
- `UPSTREAM_TIMEOUT`
- `UPSTREAM_INVALID_RESPONSE`
- `INTERNAL`

## Trends and charts

`get_sleep_patterns` and `get_weekly_summary` exist so a client can answer with context instead of a single number. The server instructions ask clients to compare a night or day with the recent average and, where the client can draw charts, to chart multi-day results. Whether a chart appears is up to the client: the server returns data, not images. Every value in `statistics` and `comparison` is calculated by this server.
