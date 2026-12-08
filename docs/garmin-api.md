# Garmin Personal API: verified facts

Accessed **2026-12-08**. These facts come only from public Garmin pages, including the OpenAPI document ("Garmin Connect Personal API", version 1.0.0) behind the swagger page. Treat everything under "Open questions" as unverified.

**Live check, 2026-12-08:** the owner ran the key exchange and `get_daily_summary` against their own account. The token endpoint returned a usable token, and the v2 daily summary returned every mapped field except sleep, which is expected. No response data is stored in this repository.

## Sources

| Source                              | URL                                                                      |
| ----------------------------------- | ------------------------------------------------------------------------ |
| Personal API overview               | https://developer.garmin.com/gc-developer-program/personal/              |
| Swagger / endpoint reference        | https://developer.garmin.com/gc-developer-program/personal/swagger-docs/ |
| Key management (requires login)     | https://connect.garmin.com/app/settings/personalApiToken                 |
| Official Python client (Apache-2.0) | https://github.com/garmin/connect-personal-api-python                    |

This project does not copy or redistribute Garmin documentation or SDK code. It only links to them.

## Availability and delivery model

- The Personal API launched on 2026-10-21. It is for individuals using their own Garmin Connect account, and it is not a partner or business program.
- It is **pull-only**: requests are plain HTTPS `GET`s over date ranges, with no webhooks and no push or ingestion requirement. This passes the phase-zero gate. On-demand retrieval works, so the no-database design stands.

## Credentials

1. The owner creates an **API key** in Garmin Connect settings. The available lifetimes are 30, 90 or 180 days, or 1 year.
2. The key is exchanged for an access token:

   ```
   POST https://personal.connectapi.garmin.com/personalapitoken-service/personal-api/personal-api-key/token
   Authorization: ApiKey <key>
   ```

   The response body is a plain-text JWT that is valid for **24 hours**. There is no refresh token: you exchange the key again.

3. Data requests send `Authorization: Bearer <access token>`.

What the adapter (`src/garmin/personal-api.ts`) does:

- Read the expiry from the JWT `exp` claim, but never trust the JWT for anything else.
- Exchange the key again when less than about 1 hour of validity remains, or on a 401 (at most once per request).
- Coalesce concurrent exchanges (see `RefreshingToken`).
- When the API key itself expires, every exchange fails. The server must then report `UPSTREAM_AUTH` with instructions to rotate the key, and must not retry in a loop.

## Endpoints (from the public swagger)

The OpenAPI document lists 28 `GET` paths on two hosts: `personal.connectapi.garmin.com` and `personal.connectapi.garmin.cn` (`GARMIN_REGION=cn`). The token endpoint is not part of it; it is documented on the overview page. Only endpoints named here are used. The range limits are the documented maximums, and our `MAX_RANGE_DAYS` (default 90) is applied on top of them. Requests longer than an upstream limit must be split into chunks.

| Tool                      | Endpoint                                                          | Upstream range limit             |
| ------------------------- | ----------------------------------------------------------------- | -------------------------------- |
| `get_daily_summary`       | `/usersummary-service/v2/dailysummaries`                          | 1 year                           |
| `get_sleep`               | `/sleep-service/sleep/dailySleepSummariesByDate`                  | 31 days                          |
| `get_heart_rate`          | `/wellness-service/wellness/dailyHeartRate?date=`                 | single day (one request per day) |
| `get_hrv`                 | `/hrv-service/hrv/daily/{from}/{to}`                              | not stated (we chunk to 28 days) |
| `get_stress`              | `/usersummary-service/stats/stress/daily/{start}/{end}`           | 28 days                          |
| `get_steps`               | `/usersummary-service/stats/steps/daily/{start}/{end}`            | 28 days                          |
| `get_body_battery`        | `/wellness-service/wellness/bodyBattery/reports/daily`            | 31 days                          |
| `get_weight`              | `/weight-service/weight/all/{start}/{end}`                        | 364 days                         |
| `get_activities`          | `/activitylist-service/activities/search/activities`              | paginated (`start`, `limit`)     |
| `get_activity_details`    | `/activity-service/activity/{id}`                                 | —                                |
| `get_fitness_age`         | `/fitnessage-service/fitnessage/v2/{calendarDate}`                | single date (latest as of it)    |
| `get_vo2_max`             | `/metrics-service/metrics/maxmet/daily/{start}/{end}`             | not stated (we chunk to 28 days) |
| `get_heart_rate_zones`    | `/biometric-service/heartRateZones/v2`                            | —                                |
| `get_spo2`                | `/wellness-service/wellness/daily/spo2acclimation/{calendarDate}` | single day                       |
| `get_hydration`           | `/usersummary-service/stats/hydration/daily/{start}/{end}`        | not stated (we chunk to 28 days) |
| `get_nutrition`           | `/nutrition-service/food/logs/{date}`                             | single day                       |
| `get_menstrual_cycle`     | `/periodichealth-service/menstrualcycle/summary/{calendarDate}`   | single day                       |
| `get_wellness_activities` | `/wellnessactivity-service/activity/summary/range/{from}/{until}` | not stated (we chunk to 28 days) |
| `get_weight_goal`         | `/goal-service/goal/user/effective/weightgoal/{start}/{end}`      | we ask for the single date       |
| `get_user_settings`       | `/userprofile-service/userprofile/settings`                       | —                                |

Heart rate needs one request per day, at most 4 at a time, so a 90-day heart rate query makes 90 upstream calls. Keep heart rate ranges short.

## Daily summary mapping

`GET /usersummary-service/v2/dailysummaries?startDate=YYYY-MM-DD&endDate=YYYY-MM-DD` returns `{ "data": [UserDailySummaryV2DTO, ...] }`. The adapter parses it with a tolerant schema (unknown fields ignored, every field optional) and maps:

| Our field                                 | Upstream field                                    |
| ----------------------------------------- | ------------------------------------------------- |
| `date`                                    | `calendarDate`                                    |
| `steps`, `distanceMeters`                 | `movement.steps.value`, `.distanceInMeters`       |
| `activeCalories`, `totalCalories`         | `calories.burnedActive`, `calories.burnedTotal`   |
| `restingHeartRateBpm`, `min…`, `max…`     | `heartRate.restingValue`, `minValue`, `maxValue`  |
| `averageStressLevel`                      | `stress.avgLevel`                                 |
| `bodyBatteryHighest`, `bodyBatteryLowest` | `bodyBattery.maxValue`, `bodyBattery.minValue`    |
| `intensityMinutes`                        | `intensityMinutes.moderate + vigorous`            |
| `sleepDurationSeconds`                    | always `null`: the v2 summary has no sleep fields |

Choices to confirm in the live check:

- `intensityMinutes` is actual minutes. Garmin's weekly goal credits vigorous minutes twice; that credit is not applied here.
- Negative heart rate, stress and Body Battery values are treated as "not enough data" and become `null`.
- Days whose mapped fields are all `null` are omitted, matching the provider contract.

## Mapping of the other tools

Every upstream schema is tolerant (unknown fields ignored, every field optional). Entries that fail to parse are skipped with a warning, never guessed. Field names come only from the OpenAPI document. The code is in `src/garmin/personal-api-mapping.ts`.

General rules:

- Timestamps are accepted as epoch milliseconds, numeric strings or ISO strings. Strings without an offset are UTC, as the API documents.
- Negative values are "not enough data" sentinels and become `null`.
- A zero duration, distance, heart rate or HRV value means "not recorded" and becomes `null`.
- Days with no mapped values are omitted.

| Tool                   | Our field                                 | Upstream field                                                                                                                                                                                                                                                                       |
| ---------------------- | ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `get_sleep`            | `date`                                    | `calendarDate` (assumed to be the wake-up date)                                                                                                                                                                                                                                      |
|                        | `startTime`, `endTime`                    | `sleepStartTimestampGMT`, `sleepEndTimestampGMT`                                                                                                                                                                                                                                     |
|                        | `durationSeconds`                         | `sleepTimeSeconds` (naps excluded). Nights with 0 are dropped.                                                                                                                                                                                                                       |
|                        | `deep…`, `light…`, `rem…`, `awakeSeconds` | `deepSleepSeconds`, `lightSleepSeconds`, `remSleepSeconds`, `awakeSleepSeconds`                                                                                                                                                                                                      |
|                        | `sleepScore`                              | `sleepScores.overall.value` (key assumed; the document does not list the keys)                                                                                                                                                                                                       |
| `get_body_battery`     | `charged`, `drained`                      | `charged`, `drained`                                                                                                                                                                                                                                                                 |
|                        | `highest`, `lowest`, `samples`            | calculated from `bodyBatteryValuesArray`, using the `bodyBatteryLevel` column                                                                                                                                                                                                        |
| `get_heart_rate`       | `restingBpm`, `minBpm`, `maxBpm`          | `restingHeartRate`, `minHeartRate`, `maxHeartRate`                                                                                                                                                                                                                                   |
|                        | `averageBpm`                              | mean of `heartRateValues`, calculated by this server (the API has no daily average)                                                                                                                                                                                                  |
| `get_hrv`              | `lastNightAverageMs`, `weeklyAverageMs`   | `hrvSummaries[].lastNightAvg`, `weeklyAvg`                                                                                                                                                                                                                                           |
|                        | `baselineLowMs`, `baselineHighMs`         | `baseline.balancedLow`, `baseline.balancedUpper`                                                                                                                                                                                                                                     |
|                        | `status`                                  | `status`, lowercased; `NONE` and `INVALID` become `null`. HTTP 204 means no data.                                                                                                                                                                                                    |
| `get_stress`           | `averageLevel`                            | `values.overallStressLevel`                                                                                                                                                                                                                                                          |
|                        | `maxLevel`, `samples`                     | always `null` or absent: this endpoint has no daily maximum and no intraday readings                                                                                                                                                                                                 |
| `get_steps`            | `steps`, `distanceMeters`, `goal`         | `totalSteps`, `totalDistance`, `stepGoal`. Days where steps and distance are both 0 are dropped.                                                                                                                                                                                     |
| `get_weight`           | `date`, `timestamp`                       | `calendarDate`, `timestampGMT`                                                                                                                                                                                                                                                       |
|                        | `weightKg`                                | `weight` (documented as kg; values above 500 are treated as grams)                                                                                                                                                                                                                   |
|                        | `bmi`, `bodyFatPercent`                   | `bmi`, `bodyFat`                                                                                                                                                                                                                                                                     |
| `get_activities`       | `id`, `name`, `type`                      | `activityId`, `activityName`, `activityType.typeKey`                                                                                                                                                                                                                                 |
|                        | `startTime`                               | `beginTimestamp`, falling back to `startTimeGMT`                                                                                                                                                                                                                                     |
|                        | duration, distance, calories, heart rate  | `duration`, `distance`, `calories`, `averageHR`, `maxHR`                                                                                                                                                                                                                             |
| `get_activity_details` | elevation, speed, training effect         | `summaryDTO`: `elevationGain`, `averageSpeed`, `maxSpeed`, `trainingEffect`, `anaerobicTrainingEffect`                                                                                                                                                                               |
|                        | `laps`                                    | always `null`: the documented API has typed split summaries, not laps                                                                                                                                                                                                                |
| `get_fitness_age`      | ages                                      | `fitnessAge`, `chronologicalAge`, `achievableFitnessAge`, `previousFitnessAge` from the most recently updated entry. The document says the body is an array, but the live API returned something else; a single object (as Garmin Connect returns on the same path) is also accepted |
|                        | `components[]`                            | `components` map; keys passed through unchanged (the document does not list them), sorted by `priority`                                                                                                                                                                              |
|                        | `derived`                                 | change since previous and difference from actual age, calculated by this server                                                                                                                                                                                                      |
| `get_vo2_max`          | `generic`, `cycling`                      | `generic` / `cycling` `.vo2MaxPreciseValue`, falling back to `vo2MaxValue`; 0 becomes `null`                                                                                                                                                                                         |

Activity paging: the server asks for `limit + 1` items to learn whether another page exists, because the API returns no total. The `activityType` filter is passed to Garmin, which accepts only **parent** type keys such as `running` or `cycling`.

### To confirm in the live check (built 2026-12-08, not yet verified)

- `sleepScores.overall` is the key of the overall sleep score.
- `calendarDate` on sleep is the wake-up date, not the date the night started.
- Body Battery readings come back without the `chunks` parameter, and their timestamps are epoch milliseconds.
- Weight is in kilograms, as documented.
- Heart rate on a day with no data returns an empty body or an object without values, not an error.
- `get_activity_details` returns 404 for an id that does not exist.
- Fitness age component keys (for example whether resting heart rate is `rhr`) and whether the array can hold more than one entry.
- VO2 max entries carry `calendarDate` inside `generic`/`cycling`, and days without an estimate are simply absent.
- Heart rate zones: the body is an array with one entry per sport, and `sport` is `DEFAULT` for the general zones. Each zone runs from its floor to the next zone's floor; zone 5 ends at `maxHeartRateUsed`.
- SpO2 hourly averages use the `spo2Level` descriptor key, and missing hours are 0 or negative.
- Hydration days with only a goal mean nothing was logged; they are dropped.
- Nutrition: `mealDetails[].meal.mealName` or `defaultMealName` names the meal, and macro values are grams.
- Menstrual cycle: dates such as `startDate` and `predictedOvulationDate` may be `ConnectDate` objects (`localDate`/`date`) or plain strings; both are accepted. `currentPhase` ids are undocumented and passed through as `currentPhaseId`; the phase shown is derived from the cycle day.
- Wellness activity timestamps may be `ConnectTimestamp` objects with a `date` field, and `summaryType` keys (`HEART_RATE`, `RMSSD_HRV`, …) are passed through lowercased.
- Weight goal values are documented as grams; values at or below the weight threshold are read as kilograms.
- User settings: format fields may be objects (`formatKey`, `dayName`) or strings. The display name is deliberately never read.

## Devices

The device the spec calls "Circa" is sold by Garmin as **CIRQA**. The API returns account-level data that has been synced to Garmin Connect, so what is available depends on what the device records. Which CIRQA metrics actually show up must be checked in the live smoke test.

## Terms

The Personal API terms sit behind a Garmin login and have **not** been reviewed for this document. From the public pages:

- The API is for personal use.
- An API key must not be shared.

An independent open-source client in which each user brings their own key fits that model. Before v1, the owner should still read the terms and confirm two things: (a) that distributing such a client is permitted, and (b) that sending one's own data to a third-party chat client is permitted.

The project avoids Garmin logos and any wording that implies endorsement.

## Open questions (need a live, owner-approved check)

- Exact response shapes and units for each endpoint other than the daily summary (see the checklist above).
- Rate limits: none are published. The client already backs off on 429 and honours `Retry-After`.
- The maximum activity page size. The documented default is 99; this server asks for at most 51.
- How far back the history window goes.
- Whether the token exchange endpoint has its own rate limits.
