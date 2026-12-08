# Architecture

```
MCP client ──stdio──────────────┐
                                ├─► McpServer (tools) ─► HealthService ─► GarminProvider
MCP client ──HTTPS /mcp─► Hono ─┘        │                    │              ├─ MockGarminProvider
                 │                       │                    │              └─ PersonalApiProvider
          Host/Origin/rate limit    Zod input/output     MemoryCache            │
          bearer auth (JWT/JWKS)    schemas              (TTL/LRU, coalescing)  HttpClient (timeouts,
                                                                                retries, host allowlist)
```

## Layers

- **Transport.** `src/index.ts` chooses one of two modes:
  - **stdio** uses `StdioServerTransport` and opens no network listener.
  - **streamable-http** serves the Hono app in `src/mcp/http.ts` on `@hono/node-server`. It is **stateless**: each POST builds a fresh `McpServer` through `createMcpHandler`, with no sessions and JSON responses, so restarts lose nothing.
- **Auth.** `src/auth/` validates bearer JWTs against the configured issuer:
  - The JWKS comes from RFC 8414 or OIDC discovery, or from `AUTH_JWKS_URL`.
  - Checks cover audience (`PUBLIC_BASE_URL/mcp`), expiry, asymmetric algorithms, the subject allowlist and required scopes.
  - Failures return 401 or 403 with a `WWW-Authenticate` challenge that points to the RFC 9728 metadata.
- **Tools.** `src/mcp/tools.ts` registers only the metrics the provider supports. Every tool:
  - is read-only and idempotent;
  - has Zod input and output schemas;
  - returns errors as `isError` results with a stable code.
- **Service.** `src/services/health.ts` is the single policy point:
  - date defaults and range limits, resolved in the configured IANA zone;
  - caching per TTL class;
  - schema validation of provider output;
  - the response envelope (`source`, `synthetic`, `timezone`, `period`, `coverage`, `missingMetrics`, `partial`, `warnings`, `fetchedAt`);
  - derived statistics;
  - opaque pagination cursors bound to the query.
- **Provider.** The `GarminProvider` interface returns normalized domain types from `src/garmin/types.ts`. `MockGarminProvider` is deterministic and includes realistic gaps. `PersonalApiProvider` uses `HttpClient` and `RefreshingToken` and maps the documented endpoints listed in [garmin-api.md](garmin-api.md). It advertises only the metrics it maps, so tools for the rest are not registered.

## Invariants

- No persistence: there is no database, disk cache or telemetry.
- Missing values are `null`, never `0`.
- Nothing upstream is logged: no bodies, tokens or identifiers.
- Remote mode fails closed if HTTPS or auth settings are missing.
