# Tools

Every tool shares these properties:

- It is read-only (`readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`).
- Dates are `YYYY-MM-DD`, interpreted in the server's `TZ`. Ranges are inclusive and future dates are rejected.
- Ranges longer than `MAX_RANGE_DAYS` (default 90) are rejected rather than truncated.

| Tool                      | Input                                                               | Notes                                                                                                                                                                                                                              |
| ------------------------- | ------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `get_daily_summary`       | `date?`                                                             | Steps, distance, calories, resting/min/max HR, stress, Body Battery range, sleep duration, intensity minutes.                                                                                                                      |
| `get_sleep`               | `date?` (wake-up date)                                              | Duration, stages, sleep score.                                                                                                                                                                                                     |
| `get_sleep_patterns`      | `startDate?`, `endDate?` (wake-up dates; default the last 7 nights) | Per night duration, stages, score, local bedtime and wake time; averages, including bedtime and wake time as minutes from midnight.                                                                                                |
| `get_weekly_summary`      | `endDate?`                                                          | 7 days of steps, distance, active calories, intensity minutes, resting HR, stress, Body Battery and sleep, with totals, averages and a comparison with the 28 days before. Sleep comes from the sleep data, not the daily summary. |
| `get_body_battery`        | `date?`, `includeSamples?`                                          | Charged, drained, highest, lowest (0–100).                                                                                                                                                                                         |
| `get_heart_rate`          | `startDate?`, `endDate?`, `includeSamples?`                         | Daily resting/avg/min/max. Samples only for a single day.                                                                                                                                                                          |
| `get_hrv`                 | `startDate?`, `endDate?`                                            | Nightly average, weekly average, baseline, status.                                                                                                                                                                                 |
| `get_stress`              | `startDate?`, `endDate?`, `includeSamples?`                         | Average and max (0–100). Samples only for a single day.                                                                                                                                                                            |
| `get_steps`               | `startDate?`, `endDate?`                                            | Steps, distance, goal, and a range total.                                                                                                                                                                                          |
| `get_weight`              | `startDate?`, `endDate?`                                            | Measurements (kg, BMI, body fat %) and derived statistics.                                                                                                                                                                         |
| `get_fitness_age`         | `date?`                                                             | Fitness age, actual, achievable and previous fitness age, contributing components with targets, and the change since the previous value.                                                                                           |
| `get_vo2_max`             | `startDate?`, `endDate?` (default the last 30 days)                 | VO2 max per day for running/walking (`generic`) and cycling, with the latest value. Days without an estimate are normal.                                                                                                           |
| `get_heart_rate_zones`    | none                                                                | Zone 1–5 bpm ranges per sport (default first), with the resting, max and lactate threshold heart rate Garmin used and the training method.                                                                                         |
| `get_spo2`                | `date?`                                                             | Blood oxygen: daily average, lowest, latest, sleep average, 7-day average and hourly averages (%). Empty when Pulse Ox is off.                                                                                                     |
| `get_hydration`           | `startDate?`, `endDate?`                                            | Logged fluid intake, goal, sweat loss and activity intake (ml) per day, with the range total and days the goal was reached. Only days with logged intake are returned.                                                             |
| `get_nutrition`           | `date?`                                                             | Logged food for one day: calorie and macro totals, goals, and meals with their foods; derived calories remaining and calorie share per macro. `null` when nothing was logged.                                                      |
| `get_menstrual_cycle`     | `date?`                                                             | Cycle day, predicted length, period length, fertile window, predicted ovulation and pregnancy fields; an estimated phase and next period date are derived. `null` when cycle tracking is not set up.                               |
| `get_wellness_activities` | `startDate?`, `endDate?` (default the last 7 days)                  | Health Snapshot and other wellness sessions with heart rate, stress, respiration, SpO2 and HRV averages, and time in heart rate zones.                                                                                             |
| `get_weight_goal`         | `date?`                                                             | The weight goal (kg) effective on the date and any target range, compared with the latest weigh-in in the 30 days before.                                                                                                          |
| `get_user_settings`       | none                                                                | Units, locale, time zone, week start, time and date format, hydration and glucose units, and training days. The display name and account ids are never returned.                                                                   |
| `get_activities`          | `startDate`, `endDate`, `activityType?`, `cursor?`, `limit?` (1–50) | Newest first, paginated via `nextCursor`.                                                                                                                                                                                          |
| `get_activity_details`    | `activityId`                                                        | Elevation, speeds, training effect, laps (laps are `null` with the Garmin Personal API).                                                                                                                                           |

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

## Cards (MCP Apps)

Every tool links an interactive card through `_meta.ui.resourceUri` (MCP Apps, protocol `2026-01-26`). Clients that support MCP Apps render the card next to the answer. Other clients ignore it and use the JSON result as before.

- There is one HTML resource per card, for example `ui://garmin/sleep-v1.html`, served as `text/html;profile=mcp-app`. Only cards for tools the provider supports are registered.
- Each card is a single self-contained document with inline CSS and script. It makes no network requests, so the client's default restrictive Content Security Policy applies. It only reads the tool result the client passes to it.
- Cards follow the client's theme (light or dark), fonts and locale. Charts have tooltips, keyboard navigation and a "Show data" table. Status colours always come with an icon and a label.
- Synthetic data is labelled on the card. Missing values are shown as gaps, never as zero.
- The server instructions ask the client not to repeat what the card already shows, and to add a short headline and insights instead.

The cards are built from `src/mcp/ui/` (styles and the browser script) and registered in `src/mcp/apps.ts`. The URI ends in a version (`-v1`). Bump `UI_VERSION` when a card changes in a way that cached copies would render wrongly.
