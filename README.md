# garmin-mcp

A self-hosted, **read-only** [Model Context Protocol](https://modelcontextprotocol.io) server that lets an MCP client query **your own** Garmin Connect health and activity data through the official Garmin Personal API.

> **Unofficial project.** This project is independent and is not affiliated with, endorsed by, or supported by Garmin. "Garmin" and "Garmin Connect" are trademarks of their owners. Nothing it returns is medical advice.

> **Status: pre-release (v0.1).** The MCP server, both transports and OAuth protection are complete. The Garmin Personal API adapter implements every tool; `get_daily_summary` has been verified against the live API and the others are awaiting a live check. See [docs/garmin-api.md](docs/garmin-api.md).

**New here? Follow the [setup guide](docs/setup.md)** to go from zero to your own data in an MCP client.

## Features

- Twenty-two read-only tools: daily summary, sleep, Body Battery, heart rate, HRV, stress, steps, weight, fitness age, VO2 max, heart rate zones, SpO2, hydration, nutrition, menstrual cycle, wellness sessions (such as Health Snapshot), weight goal, settings, activities, and activity details, plus sleep patterns and a weekly summary that compare recent days with your own 4-week baseline.
- Every response states its source, time zone, period, coverage, missing metrics and warnings. Missing values are `null` and never `0`.
- Interactive cards ([MCP Apps](docs/tools.md#cards-mcp-apps)) with charts, sleep stages and trends, rendered in clients that support them. They follow the client's light or dark theme and make no network requests.
- Two transports:
  - **stdio** for local clients. It opens no network listener.
  - **Streamable HTTP** for remote clients, protected by OAuth 2.1 bearer tokens, with RFC 9728 metadata, audience, issuer and subject checks, Origin and Host validation, rate limits, and body limits.
- No database, no disk cache and no telemetry. A small in-memory TTL/LRU cache is cleared on restart.

| Tool                      | Mock provider | Garmin Personal API      |
| ------------------------- | ------------- | ------------------------ |
| `get_daily_summary`       | ✅            | ✅ verified (2026-12-08) |
| `get_sleep`               | ✅            | built, not yet verified  |
| `get_body_battery`        | ✅            | built, not yet verified  |
| `get_heart_rate`          | ✅            | built, not yet verified  |
| `get_hrv`                 | ✅            | built, not yet verified  |
| `get_stress`              | ✅            | built, not yet verified  |
| `get_steps`               | ✅            | built, not yet verified  |
| `get_weight`              | ✅            | built, not yet verified  |
| `get_activities`          | ✅            | built, not yet verified  |
| `get_activity_details`    | ✅            | built, not yet verified  |
| `get_sleep_patterns`      | ✅            | built, not yet verified  |
| `get_weekly_summary`      | ✅            | built, not yet verified  |
| `get_fitness_age`         | ✅            | ✅ verified (2026-12-08) |
| `get_vo2_max`             | ✅            | built, not yet verified  |
| `get_heart_rate_zones`    | ✅            | built, not yet verified  |
| `get_spo2`                | ✅            | built, not yet verified  |
| `get_hydration`           | ✅            | built, not yet verified  |
| `get_nutrition`           | ✅            | built, not yet verified  |
| `get_menstrual_cycle`     | ✅            | built, not yet verified  |
| `get_wellness_activities` | ✅            | built, not yet verified  |
| `get_weight_goal`         | ✅            | built, not yet verified  |
| `get_user_settings`       | ✅            | built, not yet verified  |

"Built" means mapped from the official OpenAPI document and tested against synthetic fixtures. A tool is marked verified only after it has been checked against the live API.

## Quick start (local, synthetic data)

Requirements: Node.js 24+ and pnpm 12.

```sh
pnpm install
pnpm build
GARMIN_PROVIDER=mock TZ=Europe/Oslo node dist/index.js
```

To use it from an MCP client that supports stdio:

```json
{
  "mcpServers": {
    "garmin": {
      "command": "node",
      "args": ["/absolute/path/to/garmin-mcp/dist/index.js"],
      "env": { "GARMIN_PROVIDER": "mock", "TZ": "Europe/Oslo" }
    }
  }
}
```

You can also explore it interactively with the MCP Inspector: `npx @modelcontextprotocol/inspector node dist/index.js`.

## Using your own Garmin data

1. Create a Personal API key in Garmin Connect settings (see [docs/garmin-api.md](docs/garmin-api.md)).
2. Put it in a local `.env` file that is never committed (`cp .env.example .env`), then set `GARMIN_PROVIDER=garmin` and fill in `GARMIN_API_KEY`. On Fly.io, use `fly secrets set` instead.
3. Start the server as above, loading that file with an absolute path (clients and the Inspector may start it from another directory): `node --env-file="$PWD/.env" dist/index.js`.

To check that it works, call one tool from the command line:

```sh
npx @modelcontextprotocol/inspector --cli node --env-file="$PWD/.env" dist/index.js \
  --method tools/call --tool-name get_daily_summary --tool-arg date=2026-12-07
```

The result should show `"source": "garmin"` and `"synthetic": false`.

The server exchanges the key for a 24-hour access token, renews it automatically, and never logs either.

## Remote use

Remote mode **will not start** without HTTPS, an OAuth issuer and an allowed subject. The [setup guide](docs/setup.md) walks through all of it. In short:

1. Configure an OAuth authorization server. See [docs/authentication.md](docs/authentication.md).
2. Deploy. See [Fly.io](docs/deployment/fly-io.md) or [Docker](docs/deployment/docker.md).
3. Add `https://<your-host>/mcp` as a remote MCP server (custom connector) in your client. Remote MCP support varies by client and plan.

## Privacy model

- **Your data stays yours.** You run your own instance with your own credentials. Nothing is stored on disk or sent anywhere other than the client you connect.
- **What the client sees.** The MCP client (and its provider) receives the data your tools return, so only connect clients you trust with health data.
- **Logs** are structured JSON on stderr. Tokens, keys, response bodies and personal identifiers are never logged, and known secret fields are redacted.

## Documentation

- [Setup guide](docs/setup.md)
- [Architecture](docs/architecture.md)
- [Tools](docs/tools.md)
- [Authentication](docs/authentication.md)
- [Garmin API notes](docs/garmin-api.md)
- [Local](docs/deployment/local.md) · [Docker](docs/deployment/docker.md) · [Fly.io](docs/deployment/fly-io.md)
- [Troubleshooting](docs/troubleshooting.md)

## Development

```sh
pnpm check   # lint, format check, typecheck, tests, build
```

See [CONTRIBUTING.md](CONTRIBUTING.md). Security reports go through [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE)
