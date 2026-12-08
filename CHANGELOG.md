# Changelog

All notable changes are documented here. This project follows [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.1.0] - 2026-12-08

### Added

- MCP server with ten read-only tools: daily summary, sleep, Body Battery, heart rate, HRV, stress, steps, weight, activities, and activity details.
- A deterministic synthetic provider for development and tests.
- stdio transport (no network listener).
- Stateless Streamable HTTP transport with OAuth 2.1 bearer validation, RFC 9728 protected resource metadata, Host and Origin checks, rate limiting and request body limits.
- Fail-closed configuration validation.
- A bounded in-memory cache with request coalescing.
- An HTTP client with timeouts, retries with jitter, `Retry-After` support and a host allowlist.
- A Dockerfile, a Compose example, a Fly.io template, and CI and release workflows. The runtime image applies Debian security updates and leaves out npm, corepack and yarn.
- Phase-zero validation record and Garmin Personal API notes.
- Garmin Personal API provider (`GARMIN_PROVIDER=garmin`): API key exchange with automatic token renewal, and `get_daily_summary` from the v2 daily summaries endpoint, verified against the live API.
- The Garmin Personal API provider now serves every tool: sleep, Body Battery, heart rate, HRV, stress, steps, weight, activities and activity details. Requests are split to each endpoint's documented range limit. These tools are not yet verified against the live API.
- `get_sleep_patterns` (several nights with local bedtime and wake time) and `get_weekly_summary` (7 days compared with the 28 days before), so clients can answer with trends and charts. Server instructions now ask clients to give context and chart multi-day results.
- `get_fitness_age` (fitness age with its contributing components and the change since the previous value) and `get_vo2_max` (running/walking and cycling VO2 max).
- `get_heart_rate_zones`, `get_spo2`, `get_hydration`, `get_nutrition`, `get_menstrual_cycle`, `get_wellness_activities`, `get_weight_goal` and `get_user_settings`. These cover every remaining JSON endpoint of the Personal API except activity workouts, the activity type list and FIT downloads. Not yet verified against the live API.
- An end-to-end setup guide (`docs/setup.md`) and more troubleshooting entries.

### Changed

- Linting moved from ESLint to oxlint with type-aware rules, and the compiler from TypeScript 6.0 to TypeScript 7.
- The upstream HTTP client treats an empty JSON response (for example HTTP 204) as "no data" instead of an error.
