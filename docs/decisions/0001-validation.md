# 0001: Phase-zero validation

- Status: accepted (with open items owned by the project owner)
- Date: 2026-12-08

## Context

Before calling the real Garmin API, the specification requires a set of external facts to be verified: the API, the client, hosting, and the identity provider. Decisions must be recorded, and any material blocker must stop work.

## Gate results

| Gate                                                 | Result                    | Evidence                                                                                                                                                                                                |
| ---------------------------------------------------- | ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Personal API exists for individuals                  | **Pass**                  | Public developer pages; launched 2026-10-21. See [garmin-api.md](../garmin-api.md).                                                                                                                     |
| On-demand retrieval (no ingestion required)          | **Pass**                  | Pull-only GET endpoints over date ranges. No database is needed.                                                                                                                                        |
| Credentials, token exchange, expiry                  | **Pass (documented)**     | API key, exchanged for a 24 h JWT; no refresh token. Not yet exercised live.                                                                                                                            |
| Endpoint paths and range limits                      | **Pass (documented)**     | Public swagger. Response shapes are unverified until the live test.                                                                                                                                     |
| Rate limits, pagination details, history window      | **Open**                  | Not published. Needs a live test.                                                                                                                                                                       |
| Device coverage (CIRQA)                              | **Open**                  | Needs a live test.                                                                                                                                                                                      |
| Terms allow an open-source bring-your-own-key client | **Open**                  | The terms are behind a login. The owner must review them before v1.                                                                                                                                     |
| Primary client remote MCP availability               | **Partially verified**    | Supported on business and education tiers and, for read/fetch tools, on some individual tiers. The owner must confirm their plan.                                                                       |
| Primary client auth requirements                     | **Pass (documented)**     | OAuth 2.1 with PKCE S256 and RFC 9728 metadata. The client registers via CIMD (a client metadata document using `private_key_jwt`) or DCR, and sends `resource`.                                        |
| Fly.io cost                                          | **Pass (estimate)**       | New accounts get a $5/month usage allowance once a card is added. `arn` shared-cpu-1x with 512 MB ≈ $3.83/month (calculated from the price list); egress $0.02/GB. The allowance is **not** a hard cap. |
| OAuth provider compatible with current MCP auth      | **Pass (recommendation)** | WorkOS AuthKit: free up to 1M MAU, supports CIMD and DCR, sets `aud` to the requested resource, and publishes JWKS. Auth0 Free lacks `private_key_jwt`, so CIMD clients that use it fail there.         |

No gate blocks the design. Implementation continued as the specification allows: provider interface, mock adapter, both transports, and authentication with tests. **The real adapter is not implemented**, because it waits for the owner's key and approval.

## Decisions

1. **MCP SDK v2** (`@modelcontextprotocol/server` 2.4.0), not v1 (`@modelcontextprotocol/sdk`, maintenance only). v2 offers a fetch-shaped stateless handler (`createMcpHandler`) and resource-server auth helpers that match the current spec (2026-07-28): stateless protocol, RFC 9728 metadata, and audience validation.
2. **Stateless Streamable HTTP with JSON responses.** No sessions and no server-side state, so restarts are harmless. Only `POST /mcp` is served; `GET`/`DELETE` return 405.
3. **Resource server only.** The app validates JWT access tokens through issuer discovery or `AUTH_JWKS_URL`. It checks issuer, audience, expiry, asymmetric algorithms, and an allowlisted subject. Users and clients are managed by an external authorization server.
4. **Hono 4** (4.13.23), because the MCP adapters need `hono@^4` and 5.0.0 was too new.
5. **TypeScript 7** (the native compiler) with **oxlint** and its type-aware rules (`oxlint-tsgolint`). The project first used TypeScript 6.0 with typescript-eslint, which did not support newer TypeScript versions.
6. **Node 24 LTS** as the runtime and Docker base.
7. **Exact dependency versions** with a frozen lockfile. pnpm's `minimumReleaseAge` policy blocks packages that have only just been published.
8. **Fail closed.** Remote mode will not start without https `PUBLIC_BASE_URL` and `AUTH_ISSUER` plus `AUTH_ALLOWED_SUBJECT`. Local stdio opens no network listener.
9. **Missing data is `null`** with `missingMetrics`, `partial` and `warnings`. It is never zero. Derived statistics are labelled `derived: true`.

## Owner actions required

1. Read and accept the Garmin Personal API terms. Create a short-lived key (30 days) for development. Never paste it into chat or commit it.
2. Approve a live smoke test that confirms response shapes, rate limits and CIRQA coverage.
3. Confirm that their client plan supports remote MCP servers.
4. Choose an OAuth provider (WorkOS AuthKit is recommended) and create the tenant.
5. Set up a Fly.io account, billing alerts, and a unique app name. Do not deploy before step 4 is done.
