# Changelog

All notable changes are documented here. This project follows [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- MCP server with ten read-only tools: daily summary, sleep, Body Battery, heart rate, HRV, stress, steps, weight, activities, and activity details.
- A deterministic synthetic provider for development and tests.
- stdio transport (no network listener).
- Stateless Streamable HTTP transport with OAuth 2.1 bearer validation, RFC 9728 protected resource metadata, Host and Origin checks, rate limiting and request body limits.
- Fail-closed configuration validation.
- A bounded in-memory cache with request coalescing.
- An HTTP client with timeouts, retries with jitter, `Retry-After` support and a host allowlist.
- A Dockerfile, a Compose example, a Fly.io template, and CI and release workflows.
- Phase-zero validation record and Garmin Personal API notes.
- Garmin Personal API provider (`GARMIN_PROVIDER=garmin`): API key exchange with automatic token renewal, and `get_daily_summary` from the v2 daily summaries endpoint. Not yet verified against the live API.
