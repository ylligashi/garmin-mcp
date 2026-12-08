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

| Tool                   | Endpoint                                                | Upstream range limit |
| ---------------------- | ------------------------------------------------------- | -------------------- |
| `get_daily_summary`    | `/usersummary-service/v2/dailysummaries` (implemented)  | 1 year               |
| `get_sleep`            | `/sleep-service/sleep/dailySleepSummariesByDate`        | 31 days              |
| `get_heart_rate`       | `/wellness-service/wellness/dailyHeartRate?date=`       | single day           |
| `get_hrv`              | `/hrv-service/hrv/daily/{from}/{to}`                    | not stated           |
| `get_stress`           | `/usersummary-service/stats/stress/daily/{start}/{end}` | 28 days              |
| `get_steps`            | `/usersummary-service/stats/steps/daily/{start}/{end}`  | 28 days              |
| `get_body_battery`     | `/wellness-service/wellness/bodyBattery/reports/daily`  | 31 days              |
| `get_weight`           | `/weight-service/weight/all/{start}/{end}`              | 364 days             |
| `get_activities`       | `/activitylist-service/activities/search/activities`    | paginated            |
| `get_activity_details` | `/activity-service/activity/{id}`                       | —                    |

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

## Devices

The device the spec calls "Circa" is sold by Garmin as **CIRQA**. The API returns account-level data that has been synced to Garmin Connect, so what is available depends on what the device records. Which CIRQA metrics actually show up must be checked in the live smoke test.

## Terms

The Personal API terms sit behind a Garmin login and have **not** been reviewed for this document. From the public pages:

- The API is for personal use.
- An API key must not be shared.

An independent open-source client in which each user brings their own key fits that model. Before v1, the owner should still read the terms and confirm two things: (a) that distributing such a client is permitted, and (b) that sending one's own data to a third-party chat client is permitted.

The project avoids Garmin logos and any wording that implies endorsement.

## Open questions (need a live, owner-approved check)

- Exact response shapes, field names and units for each endpoint. Zod schemas will be written from real responses and kept tolerant of extra fields.
- Rate limits: none are published. The client already backs off on 429 and honours `Retry-After`.
- Activity search pagination parameters (start/limit) and the maximum page size.
- How far back the history window goes.
- Whether the token exchange endpoint has its own rate limits.
