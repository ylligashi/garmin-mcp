# Setup guide: from zero to your own Garmin data in an MCP client

This guide takes you from nothing to a private, remote MCP server that only you can use, backed by your own Garmin Connect data. Plan on 30 to 45 minutes. Every step is something you do yourself, with your own accounts.

You will set up three things:

| Piece                   | What it is for                                    | Cost (checked 2026-12-08)                       |
| ----------------------- | ------------------------------------------------- | ----------------------------------------------- |
| Garmin Personal API key | Lets the server read your Garmin data             | Free                                            |
| WorkOS AuthKit          | Signs you in, so nobody else can call your server | Free up to 1M monthly active users              |
| Fly.io                  | Runs the server on the internet with HTTPS        | About $4/month for one always-on 512 MB machine |

If you only want to use the server on your own computer with a client that supports stdio, you need just the first part. Stop after [Part 2](#part-2-try-it-locally).

> **Before you start:** this is an unofficial project, not affiliated with Garmin. The data it returns is not medical advice. Your MCP client and its model provider will see whatever data your tools return, so only connect clients you trust with health data.

## What you need

- A Garmin Connect account with a device that syncs to it.
- Node.js 24 or later and pnpm 12 (`corepack enable` installs pnpm).
- `git`, and a terminal. The commands below are for macOS or Linux with zsh or bash.
- For remote use: a WorkOS account, a Fly.io account with a payment card, and an MCP client that supports remote servers (custom connectors). Support for remote MCP servers varies by client and plan.

**Tip for zsh users:** paste commands without trailing `# comments`. Interactive zsh does not treat `#` as a comment by default, so the comment is passed to the command as arguments and it fails with a confusing error.

---

## Part 1: Create your Garmin Personal API key

1. Sign in at [Garmin Connect](https://connect.garmin.com) and open **Settings → Personal API** ([direct link](https://connect.garmin.com/app/settings/personalApiToken)).
2. Create a key. Pick a lifetime (30, 90 or 180 days, or 1 year) and note the expiry date in your calendar. When it expires, the tools return `UPSTREAM_AUTH` until you create a new one.
3. Copy the key once, straight into the `.env` file in the next part. Treat it like a password:
   - never paste it into a chat, an issue or a commit;
   - never type it on a command line, where it lands in shell history;
   - do not share it. Garmin's terms are personal use only.

## Part 2: Try it locally

```sh
git clone <repo-url> garmin-mcp
cd garmin-mcp
pnpm install --frozen-lockfile
pnpm build
cp .env.example .env
```

Open `.env` in an editor and set:

```
GARMIN_PROVIDER=garmin
GARMIN_API_KEY=<paste your key here>
TZ=<your IANA time zone, for example Europe/Oslo>
```

`.env` is gitignored. Leave the remote settings as they are for now.

Check that real data comes back. Use `$PWD` so the path is absolute; a relative `--env-file` path fails with `.env: not found` because the Inspector starts the server from another directory:

```sh
npx @modelcontextprotocol/inspector --cli node --env-file="$PWD/.env" dist/index.js \
  --method tools/call --tool-name get_daily_summary --tool-arg date=YYYY-MM-DD
```

Replace `YYYY-MM-DD` with yesterday's date. The result should include `"source": "garmin"` and `"synthetic": false`. If you see `"synthetic": true`, the file was not loaded or `GARMIN_PROVIDER` is still `mock`.

To explore every tool in a browser UI, drop `--cli` and the `--method …` arguments.

**Local use with a stdio client.** Point your client at the built server and the same file:

```json
{
  "mcpServers": {
    "garmin": {
      "command": "node",
      "args": ["--env-file=/absolute/path/to/garmin-mcp/.env", "/absolute/path/to/garmin-mcp/dist/index.js"]
    }
  }
}
```

That is all you need for local use. The rest of this guide is for remote access.

## Part 3: Set up sign-in with WorkOS AuthKit

The server never handles passwords. It only accepts access tokens signed by an authorization server that you control. These steps use WorkOS AuthKit; any OAuth 2.1 server that supports the same features works.

First, pick your Fly.io app name, because the server URL depends on it. The name must be globally unique, for example `garmin-mcp-<something>`. Your MCP endpoint will be `https://<app>.fly.dev/mcp`.

1. Create a WorkOS account and stay in the **Staging** environment while testing.
2. Go to **Connect → Configuration**:
   - turn on **Client ID Metadata Document (CIMD)**;
   - also turn on **Dynamic Client Registration** if your client does not support CIMD yet.
3. Add a **Resource Indicator** equal to `https://<app>.fly.dev/mcp`, exactly, and mark it **Set as default**. Without it, WorkOS issues tokens for the wrong audience and the server rejects every request.
4. Note your AuthKit domain, for example `https://<subdomain>.authkit.app`. Open `https://<subdomain>.authkit.app/.well-known/oauth-authorization-server` in a browser; if it returns JSON, the domain is right.
5. Create **your own user**. Open your AuthKit domain, choose **Sign up**, and register with your email address. This is a new account on _your_ AuthKit, not your Garmin login and not your WorkOS dashboard login. If sign-in later says "Invalid email or password", it is usually because this account does not exist yet.
6. In the WorkOS dashboard, open **Users**, click your user, and copy the id. It starts with `user_`. You will put it in `AUTH_ALLOWED_SUBJECT`, so that only you get in, even if someone else signs up on your AuthKit.

Details and other providers: [authentication.md](authentication.md).

## Part 4: Deploy to Fly.io

1. Install the CLI and sign in:

   ```sh
   brew install flyctl
   fly auth login
   ```

2. **Add a payment card** in the Fly dashboard. Without one, trial machines are stopped after a few minutes and your client will see the server disappear.

3. Create the app. This reserves the name and starts nothing:

   ```sh
   fly apps create <app>
   ```

4. Create your deployment config from the template. Your copy is gitignored:

   ```sh
   cp fly.toml.example fly.toml
   ```

   Edit `fly.toml` and set `app`, `primary_region`, `TZ`, `GARMIN_PROVIDER = "garmin"`, `PUBLIC_BASE_URL = "https://<app>.fly.dev"`, and `AUTH_ISSUER = "https://<subdomain>.authkit.app"`. Optionally add `AUTH_JWKS_URL = "https://<subdomain>.authkit.app/oauth2/jwks"` to pin the signing keys instead of discovering them. Never put the key or your user id in this file.

5. Store the two secrets. The first line copies the key from your local `.env` without printing it. In the second line, replace the **whole** placeholder with the id you copied in Part 3; a common mistake is to leave the placeholder in place, after which every request is refused with "subject not allowlisted".

   ```sh
   grep '^GARMIN_API_KEY=' .env | fly secrets import --stage
   printf 'AUTH_ALLOWED_SUBJECT=%s\n' 'REPLACE_WITH_YOUR_user_ID' | fly secrets import --stage
   fly secrets list
   ```

   `fly secrets list` should show both names, never their values.

6. Deploy one machine and check it:

   ```sh
   fly deploy --ha=false
   fly status
   curl https://<app>.fly.dev/health
   curl -i -X POST https://<app>.fly.dev/mcp
   curl https://<app>.fly.dev/.well-known/oauth-protected-resource/mcp
   ```

   Expected:
   - `fly status` lists exactly one machine, `started`, with its check `passing`;
   - `/health` returns `{"status":"ok"}`;
   - the `POST` returns **401** with a `WWW-Authenticate` header. That is correct: it proves the server is refusing anonymous calls;
   - the last call returns JSON naming your AuthKit domain.

   If the machine keeps restarting, run `fly logs`. The server exits with code 78 and lists the names of any missing or invalid settings.

## Part 5: Connect your MCP client

1. In your client, add a remote MCP server (often called a custom connector or app) with the URL `https://<app>.fly.dev/mcp`. Authentication: OAuth.
2. The client opens your AuthKit sign-in page. Sign in with the account you created in Part 3, step 5.
3. Make sure the connector is actually **enabled** for the chat or workspace you are using. Some clients keep a saved connection separately from the list of tools available in a conversation, and will say the server is "not installed" until you enable it there.
4. Ask something like "How did I sleep last night?" or "Show my steps for the last 7 days." The client should call the Garmin tools and the results should say `source: garmin`.

If sign-in succeeds but tool calls fail, run `fly logs` while you retry:

| Log message                                                           | Fix                                                                                                                                                                                             |
| --------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `access token subject not allowlisted`                                | `AUTH_ALLOWED_SUBJECT` does not match your `user_…` id. Set it again (Part 4, step 5).                                                                                                          |
| `access token rejected` with reason `ERR_JWT_CLAIM_VALIDATION_FAILED` | The `aud` or `iss` claim is wrong. Check that the WorkOS resource indicator is set as default and is exactly `PUBLIC_BASE_URL/mcp`, and that `AUTH_ISSUER` matches your AuthKit domain exactly. |
| `access token rejected` with reason `ERR_JWT_EXPIRED`                 | The client holds an old token. Disconnect and reconnect the connector.                                                                                                                          |
| `UPSTREAM_AUTH` in tool results                                       | The Garmin key expired or was revoked. Create a new one and import it again.                                                                                                                    |

Changing a secret restarts the machine automatically. Changing `fly.toml` needs another `fly deploy --ha=false`.

---

## Day-to-day

- **Update:** `git pull`, then `fly deploy --ha=false`.
- **Rotate the Garmin key:** create a new key, put it in `.env`, run the `grep … | fly secrets import` line again, then revoke the old key in Garmin Connect.
- **Pause:** `fly scale count 0`. **Remove everything:** `fly apps destroy <app>`, delete the WorkOS environment, and revoke the Garmin key.
- **Costs:** set a billing alert in the Fly dashboard. The free allowance is not a spending cap.

## What the server can and cannot tell you

- Every result states its source, time zone, period, coverage and missing metrics. Missing values are `null`, never `0`.
- Heart rate is fetched one day per request, so keep heart rate ranges short.
- Stress has a daily average but no daily maximum or intraday readings through the Personal API.
- Activity details include summary figures and training effect, but no laps.
- What exists depends on what your device records and has synced to Garmin Connect.

See [tools.md](tools.md) for each tool and [garmin-api.md](garmin-api.md) for exactly which Garmin fields are used.
