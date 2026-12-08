# Fly.io

> Do not deploy until OAuth is configured ([authentication.md](../authentication.md)). The server refuses to start without it anyway.

## Cost (estimate, checked 2026-12-08)

- One `shared-cpu-1x` machine with 512 MB in `arn` (Stockholm) costs about **$3.83/month** if it runs all the time. This is calculated from Fly's price list, not a quoted figure.
- Outbound data is $0.02/GB, and is negligible for JSON responses.
- New accounts get a **$5/month usage allowance** once a card is added. The allowance is **not a spending cap**.
- Your other apps and your OAuth provider also count toward the total.

Check current pricing before you deploy. Set up billing alerts in the Fly dashboard.

To cut cost, set `auto_stop_machines = "stop"` and `min_machines_running = 0`. The trade-off is a cold start on the first request.

## Steps

1. Install `flyctl` (`brew install flyctl` on macOS) and run `fly auth login`.
2. Reserve an app name. This creates an empty app and starts nothing:

   ```sh
   fly apps create <app>
   ```

3. Configure OAuth first ([authentication.md](../authentication.md)), using `https://<app>.fly.dev/mcp` as the resource indicator.
4. Copy the template (your copy is gitignored), then set the app name, `PUBLIC_BASE_URL=https://<app>.fly.dev`, `AUTH_ISSUER`, `TZ` and `GARMIN_PROVIDER = "garmin"`:

   ```sh
   cp fly.toml.example fly.toml
   ```

5. Store secrets without printing them or leaving them in shell history. The first command reads the key line from your local `.env`; `--stage` saves without starting anything:

   ```sh
   grep '^GARMIN_API_KEY=' .env | fly secrets import --stage
   printf 'AUTH_ALLOWED_SUBJECT=%s\n' 'user_XXXXXXXX' | fly secrets import --stage
   fly secrets list
   ```

6. Deploy a single machine and check it. `fly status` should list exactly one machine, and the unauthenticated `POST` should return 401 with a `WWW-Authenticate` header:

   ```sh
   fly deploy --ha=false
   fly status
   curl https://<app>.fly.dev/health
   curl -i -X POST https://<app>.fly.dev/mcp
   curl https://<app>.fly.dev/.well-known/oauth-protected-resource/mcp
   ```

7. In your MCP client, add a remote server (custom connector) with URL `https://<app>.fly.dev/mcp`, complete the OAuth sign-in, and check that the tools are listed. Remote MCP support varies by client and plan.

## Operations

- **Logs:** `fly logs` (JSON, redacted).
- **Stop:** `fly scale count 0`. **Destroy:** `fly apps destroy <app>`.
- **Rollback:** `fly releases`, then `fly deploy --image <previous-image>`.
