# Contributing

Thanks for helping. Please keep in mind that this project handles personal health data.

## Development

```sh
pnpm install
pnpm dev            # run from source (stdio, needs GARMIN_PROVIDER=mock)
pnpm test           # unit + integration tests
pnpm check          # lint, format check, typecheck, tests, build
```

Requirements: Node.js 24+ and pnpm 12. Dependencies are pinned exactly, and CI installs with `--frozen-lockfile`.

## Rules

- **Synthetic data only.** Tests, fixtures, issues and pull requests must never contain real Garmin responses, API keys, tokens or health records. Use `MockGarminProvider` or hand-written fixtures under `tests/fixtures/`.
- **Only documented API surface.** New metrics or endpoints must be backed by the official Garmin Personal API documentation. Record the link in `docs/garmin-api.md`. Never guess routes or fields.
- **Missing is not zero.** Unavailable values are `null` and are listed in `missingMetrics`.
- **Read-only.** Tools must not modify anything upstream, and every tool keeps `readOnlyHint: true`.
- **No new persistence or telemetry.** Do not add a database, disk cache or analytics.

## Pull requests

- Keep each change focused, and add tests for new behaviour.
- Update the docs and `CHANGELOG.md` when user-visible behaviour changes.
- CI must pass (lint, types, tests, build, secret scan, audit, container scan).

## Layout

```
src/
  auth/       bearer-token verification and RFC 9728 metadata
  cache/      bounded in-memory TTL/LRU cache
  garmin/     provider interface, HTTP client, mock provider
  mcp/        MCP server, tools, Streamable HTTP app
  services/   HealthService: validation, ranges, envelopes, statistics
  utils/      dates (DST-safe), errors, logging (redacting), statistics
tests/
  unit/ integration/ fixtures/
```
