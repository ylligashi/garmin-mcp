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

1. Install `flyctl` and run `fly auth login`.
2. Copy the template; your copy is gitignored:

   ```sh
   cp fly.toml.example fly.toml
   # edit: app name, PUBLIC_BASE_URL=https://<app>.fly.dev, AUTH_ISSUER, TZ
   fly launch --no-deploy --copy-config
   ```

3. Set secrets without exposing them in shell history:

   ```sh
   fly secrets set AUTH_ALLOWED_SUBJECT="$(cat ./subject.txt)"   # or type at an interactive prompt
   # Garmin key: read it from a local file, then delete the file
   printf 'GARMIN_API_KEY=%s\n' "$(cat ./garmin-key.txt)" | fly secrets import
   ```

   Then set `GARMIN_PROVIDER = "garmin"` in your `fly.toml`.

4. Deploy a single machine:

   ```sh
   fly deploy --ha=false
   fly status            # expect exactly one machine
   curl https://<app>.fly.dev/health
   curl -i -X POST https://<app>.fly.dev/mcp   # expect 401 with WWW-Authenticate
   ```

5. In your MCP client, add a remote server (custom connector) with URL `https://<app>.fly.dev/mcp`, complete the OAuth sign-in, and check that the tools are listed. Remote MCP support varies by client and plan.

## Operations

- **Logs:** `fly logs` (JSON, redacted).
- **Stop:** `fly scale count 0`. **Destroy:** `fly apps destroy <app>`.
- **Rollback:** `fly releases`, then `fly deploy --image <previous-image>`.
