# Setup guide: from zero to your own Garmin data in an MCP client

This guide takes you from nothing to a private, remote MCP server that only you can use, backed by your own Garmin Connect data. Plan on 30 to 45 minutes. Every step is something you do yourself, with your own accounts.

You will set up three things:

| Piece                   | What it is for                                    | Cost (checked 2026-12-08)                                                       |
| ----------------------- | ------------------------------------------------- | ------------------------------------------------------------------------------- |
| Garmin Personal API key | Lets the server read your Garmin data             | Free                                                                            |
| WorkOS AuthKit          | Signs you in, so nobody else can call your server | Free up to 1M monthly active users                                              |
| Fly.io                  | Runs the server on the internet with HTTPS        | About $3.70 to $4 a month for one always-on 512 MB machine, depending on region |

If you only want to use the server on your own computer with a client that supports stdio, you need just the first two parts. Stop after [Part 2](#part-2-try-it-locally).

> **Before you start:** this is an unofficial project, not affiliated with Garmin. The data it returns is not medical advice. Your MCP client and its model provider will see whatever data your tools return, so only connect clients you trust with health data.

## What you need

- A Garmin Connect account with a device that syncs to it.
- [Node.js](https://nodejs.org/en/download) 24 or later, and [Git](https://git-scm.com/downloads).
- A terminal: Terminal on macOS, any shell on Linux, or **PowerShell** on Windows.
- For remote use: a [WorkOS](https://workos.com) account, a [Fly.io](https://fly.io/app/sign-up) account with a payment card, and an MCP client that supports remote servers (custom connectors). Support for remote MCP servers varies by client and plan.

Install Node.js and Git if you do not have them yet:

| System  | Commands                                                                                                                                                                                                                  |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| macOS   | `brew install node git`, or the installers from [nodejs.org](https://nodejs.org/en/download) and [git-scm.com](https://git-scm.com/downloads)                                                                             |
| Linux   | Git from your package manager (`sudo apt install git`, `sudo dnf install git`). Node.js 24+ from [nodejs.org](https://nodejs.org/en/download), which lists nvm and other options; distribution packages are often too old |
| Windows | `winget install OpenJS.NodeJS.LTS Git.Git` in PowerShell, then open a new PowerShell window                                                                                                                               |

Then check the versions and turn on pnpm. Corepack installs the pnpm version this project pins. Node.js 25 and later no longer include Corepack; if `corepack` is not found, run `npm install -g corepack` first.

```sh
node --version
git --version
corepack enable
```

On Windows, if PowerShell refuses to run `npm`, `npx` or `pnpm` with "running scripts is disabled on this system", allow local scripts for your user once:

```powershell
Set-ExecutionPolicy -Scope CurrentUser RemoteSigned
```

**How commands are shown.** Commands that differ by system have a **macOS and Linux** block (bash or zsh) and a **Windows** block (PowerShell). Commands without a label work the same everywhere. Windows users can also use [WSL](https://learn.microsoft.com/windows/wsl/install) and follow the Linux commands.

**Tip for zsh users:** paste commands without trailing `# comments`. Interactive zsh does not treat `#` as a comment by default, so the comment is passed to the command as arguments and it fails with a confusing error.

## Where every value comes from

Keep this table open while you work. Secrets go only in `.env` (local) or `fly secrets` (remote), never in `fly.toml`, a chat, an issue or a commit.

| Setting                | Where you get it                                                                                         | Where it goes            | Secret? |
| ---------------------- | -------------------------------------------------------------------------------------------------------- | ------------------------ | ------- |
| `GARMIN_API_KEY`       | Garmin Connect → Settings → **Personal API Key** ([Part 1](#part-1-create-your-garmin-personal-api-key)) | `.env` and `fly secrets` | Yes     |
| `GARMIN_REGION`        | Only for Garmin Connect China accounts: `cn`. Leave it out otherwise (the default is `global`)           | `.env` and `fly.toml`    | No      |
| `TZ`                   | Your IANA time zone, for example `Europe/Oslo` ([how to find it](#find-your-time-zone))                  | `.env` and `fly.toml`    | No      |
| `PUBLIC_BASE_URL`      | `https://<app>.fly.dev`, where `<app>` is the Fly app name you choose                                    | `fly.toml`               | No      |
| `AUTH_ISSUER`          | WorkOS → **Connect → Configuration** → AuthKit domain, for example `https://<subdomain>.authkit.app`     | `fly.toml`               | No      |
| `AUTH_JWKS_URL`        | Optional: your AuthKit domain followed by `/oauth2/jwks`                                                 | `fly.toml`               | No      |
| `AUTH_ALLOWED_SUBJECT` | WorkOS → **Users** → your user → the id starting with `user_`                                            | `fly secrets`            | Yes     |

---

## Part 1: Create your Garmin Personal API key

The [Personal API](https://developer.garmin.com/gc-developer-program/personal/personal-api) is Garmin's official, read-only API for your own data. Any Garmin Connect account can create a key; there is no developer application. Keys are created on the **web** version of Garmin Connect, not in the phone app.

1. Open [connect.garmin.com](https://connect.garmin.com) in a browser and sign in with your usual Garmin account.
2. Open **Settings** (on some accounts it is called **Account Settings**) and choose **Personal API Key**, near the bottom of the list. Direct link: [connect.garmin.com/app/settings/personalApiToken](https://connect.garmin.com/app/settings/personalApiToken).
3. Select **Create Key** and accept the Terms and Conditions.
4. Choose an expiration: 30 days, 90 days, 180 days or 1 year. The menu shows the exact expiry date for each option. Put that date in your calendar. Garmin also emails you about a week before the key expires.
5. Generate the key and **copy it straight away**. Garmin shows it only once. If you lose it, delete it and create a new one.
6. The page now lists the key as **Active**, with its creation and expiry dates.

Treat the key like a password:

- paste it only into the `.env` file in Part 2, never into a chat, an issue or a commit;
- never type it on a command line, where it lands in shell history;
- do not share it. Garmin's terms are for individuals reading their own data, not for apps serving other people.

Good to know:

- You can have one key at a time. To replace it, delete the current key on the same page, then create a new one. The old key and every token made from it stop working immediately.
- When the key expires or is deleted, the tools return `UPSTREAM_AUTH` until you put a new key in place ([Day-to-day](#day-to-day)).
- Accounts on Garmin Connect China use the China API host. Set `GARMIN_REGION=cn` in `.env`, and add `GARMIN_REGION = "cn"` under `[env]` in `fly.toml`.
- Garmin's own references: [Personal API overview](https://developer.garmin.com/gc-developer-program/personal/personal-api), [FAQ](https://developer.garmin.com/gc-developer-program/personal/personal-faq/), [endpoint reference](https://developer.garmin.com/gc-developer-program/personal/swagger-docs/). The endpoints this server uses are listed in [garmin-api.md](garmin-api.md).

## Part 2: Try it locally

Clone the repository (use the clone URL from the green **Code** button on its GitHub page), install and build:

```sh
git clone <repo-url> garmin-mcp
cd garmin-mcp
pnpm install --frozen-lockfile
pnpm build
```

Create your settings file from the example:

macOS and Linux:

```sh
cp .env.example .env
```

Windows (PowerShell):

```powershell
Copy-Item .env.example .env
```

Open `.env` in a text editor (for example `nano .env` on Linux, `open -e .env` on macOS, or `notepad .env` on Windows) and set these three lines. Leave everything else as it is for now:

```
GARMIN_PROVIDER=garmin
GARMIN_API_KEY=<paste your key here>
TZ=<your IANA time zone, for example Europe/Oslo>
```

`.env` is gitignored, so it never ends up in a commit.

### Find your time zone

`TZ` decides which local day "today" and "last night" mean. Use the IANA name, not an abbreviation such as `CET`:

- macOS: run `readlink /etc/localtime` and use the part after `zoneinfo/`, for example `Europe/Oslo`.
- Linux: run `timedatectl show -p Timezone --value`, or `cat /etc/timezone` where `timedatectl` is not available.
- Windows: Windows uses its own names (such as `W. Europe Standard Time`). In PowerShell 7 or later, this prints the IANA name:

  ```powershell
  $iana = $null; [System.TimeZoneInfo]::TryConvertWindowsIdToIanaId((Get-TimeZone).Id, [ref]$iana) | Out-Null; $iana
  ```

  In the older Windows PowerShell 5.1, run `(Get-TimeZone).Id` and look up the IANA name in the list below.

- Or pick yours from the [list of IANA time zones](https://en.wikipedia.org/wiki/List_of_tz_database_time_zones).

### Check that real data comes back

Run this from the `garmin-mcp` folder. It uses `$PWD` so the path is absolute; a relative `--env-file` path fails with `.env: not found`, because the Inspector starts the server from another directory.

macOS and Linux:

```sh
npx @modelcontextprotocol/inspector --cli node --env-file="$PWD/.env" dist/index.js \
  --method tools/call --tool-name get_daily_summary --tool-arg date=YYYY-MM-DD
```

Windows (PowerShell):

```powershell
npx @modelcontextprotocol/inspector --cli node --env-file="$PWD\.env" dist\index.js `
  --method tools/call --tool-name get_daily_summary --tool-arg date=YYYY-MM-DD
```

Replace `YYYY-MM-DD` with yesterday's date. The result should include `"source": "garmin"` and `"synthetic": false`.

- `"synthetic": true` means the file was not loaded or `GARMIN_PROVIDER` is still `mock`.
- `UPSTREAM_AUTH` means the key is wrong, expired or deleted. Create a new one (Part 1).

To explore every tool in a browser UI, drop `--cli` and the `--method …` arguments.

### Local use with a stdio client

Point your client at the built server and the same file. Use absolute paths:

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

Absolute paths look like `/Users/<you>/garmin-mcp/...` on macOS, `/home/<you>/garmin-mcp/...` on Linux, and `C:/Users/<you>/garmin-mcp/...` on Windows. On Windows, use forward slashes as shown, or double every backslash (`C:\\Users\\...`), because a single backslash is not valid in JSON. Run `pwd` in the `garmin-mcp` folder to see its path.

That is all you need for local use. The rest of this guide is for remote access.

## Part 3: Set up sign-in with WorkOS AuthKit

The server never handles passwords. It only accepts access tokens signed by an authorization server that you control. These steps use WorkOS AuthKit; any OAuth 2.1 server that supports the same features works ([authentication.md](authentication.md)).

**First, choose your Fly.io app name**, because the server URL depends on it. It must be globally unique, lowercase, for example `garmin-mcp-<something>`. Your MCP endpoint will be `https://<app>.fly.dev/mcp`. You reserve the name in Part 4.

1. **Create a WorkOS account** at [workos.com](https://workos.com) and open the [WorkOS Dashboard](https://dashboard.workos.com). Use the environment selector at the top to stay in the **Staging** environment while testing. Each environment has its own AuthKit domain, users and settings, so if you move to Production later, repeat this part there.
2. **Turn on client registration.** In the sidebar, open **Connect → Configuration**. Under MCP Auth:
   - turn on **Client ID Metadata Document (CIMD)**. It is off by default;
   - also turn on **Dynamic Client Registration** if your MCP client does not support CIMD yet. When in doubt, turn on both.
3. **Add your server as a resource indicator.** On the same page, in the **MCP resource indicators** section, add `https://<app>.fly.dev/mcp` exactly: `https`, no trailing slash, ending in `/mcp`. Then open the **…** menu next to it and select **Set as default**. Without this, WorkOS issues tokens for the wrong audience and the server rejects every request.
4. **Copy your AuthKit domain.** It is shown on the same **Connect → Configuration** page (and under **Domains** in the sidebar) and looks like `https://<subdomain>.authkit.app`. This is your `AUTH_ISSUER`. To check it, open `https://<subdomain>.authkit.app/.well-known/oauth-authorization-server` in a browser. If it returns JSON, the domain is right.
5. **Create your own user.** Open your AuthKit domain (`https://<subdomain>.authkit.app`) in a browser, choose **Sign up**, and register with your email address. This is a new account on _your_ AuthKit. It is not your Garmin login and not your WorkOS dashboard login. If sign-in later says "Invalid email or password", it is usually because this account does not exist yet.
6. **Copy your user id.** In the WorkOS Dashboard sidebar, open **Users**, click the user you just created, and copy its id. It starts with `user_`. This is your `AUTH_ALLOWED_SUBJECT`. It makes sure only you get in, even if someone else signs up on your AuthKit.

## Part 4: Deploy to Fly.io

1. **Create a Fly.io account** at [fly.io/app/sign-up](https://fly.io/app/sign-up), then install the CLI ([install guide](https://docs.fly.io/flyctl/install/)):

   macOS:

   ```sh
   brew install flyctl
   ```

   Linux, or macOS without Homebrew. Add the lines the script prints to your shell profile (`~/.bashrc` or `~/.zshrc`), then open a new terminal:

   ```sh
   curl -L https://fly.io/install.sh | sh
   ```

   Windows (PowerShell). Open a new PowerShell window afterwards. If `pwsh` is not found, use `powershell` instead:

   ```powershell
   pwsh -Command "iwr https://fly.io/install.ps1 -useb | iex"
   ```

   Then sign in. This opens a browser:

   ```sh
   fly auth login
   ```

2. **Add a payment card** on the billing page of your organization: [fly.io/dashboard/personal/billing](https://fly.io/dashboard/personal/billing). Without one, trial machines are stopped after a few minutes and your client will see the server disappear. With a card, Fly includes $5 of usage a month, which covers one small machine. That allowance is **not** a spending cap; see [fly-io.md](deployment/fly-io.md) for keeping costs down.

3. **Create the app.** This reserves the name and starts nothing:

   ```sh
   fly apps create <app>
   ```

4. **Create your deployment config** from the template. Your copy is gitignored:

   macOS and Linux:

   ```sh
   cp fly.toml.example fly.toml
   ```

   Windows (PowerShell):

   ```powershell
   Copy-Item fly.toml.example fly.toml
   ```

   Edit `fly.toml` and set:

   | Key               | Value                                                                                                                                    |
   | ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
   | `app`             | `<app>`                                                                                                                                  |
   | `primary_region`  | A region near you. `fly platform regions` lists them with their codes. Prices vary slightly by region; `iad` and `ewr` are the cheapest. |
   | `TZ`              | Same as in `.env`                                                                                                                        |
   | `GARMIN_PROVIDER` | `"garmin"`                                                                                                                               |
   | `PUBLIC_BASE_URL` | `"https://<app>.fly.dev"`                                                                                                                |
   | `AUTH_ISSUER`     | `"https://<subdomain>.authkit.app"`, exactly as copied in Part 3, step 4, with no trailing slash                                         |
   | `AUTH_JWKS_URL`   | Optional: `"https://<subdomain>.authkit.app/oauth2/jwks"` to pin the signing keys instead of discovering them                            |

   Never put the Garmin key or your user id in this file.

5. **Store the two secrets.** The first line copies the key from your local `.env` without printing it. In the second line, replace the **whole** placeholder with the `user_…` id from Part 3, step 6. A common mistake is to leave the placeholder in place, after which every request is refused with "subject not allowlisted".

   macOS and Linux:

   ```sh
   grep '^GARMIN_API_KEY=' .env | fly secrets import --stage
   printf 'AUTH_ALLOWED_SUBJECT=%s\n' 'REPLACE_WITH_YOUR_user_ID' | fly secrets import --stage
   fly secrets list
   ```

   Windows (PowerShell):

   ```powershell
   Select-String -Path .env -Pattern '^GARMIN_API_KEY=' | ForEach-Object Line | fly secrets import --stage
   'AUTH_ALLOWED_SUBJECT=REPLACE_WITH_YOUR_user_ID' | fly secrets import --stage
   fly secrets list
   ```

   `fly secrets list` should show both names, never their values.

6. **Deploy one machine and check it:**

   ```sh
   fly deploy --ha=false
   fly status
   ```

   Then check the endpoints. macOS and Linux:

   ```sh
   curl https://<app>.fly.dev/health
   curl -i -X POST https://<app>.fly.dev/mcp
   curl https://<app>.fly.dev/.well-known/oauth-protected-resource/mcp
   ```

   Windows (PowerShell). Type `curl.exe`, because plain `curl` in Windows PowerShell is a different command with other options:

   ```powershell
   curl.exe https://<app>.fly.dev/health
   curl.exe -i -X POST https://<app>.fly.dev/mcp
   curl.exe https://<app>.fly.dev/.well-known/oauth-protected-resource/mcp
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
| `UPSTREAM_AUTH` in tool results                                       | The Garmin key expired or was deleted. Create a new one and import it again ([Day-to-day](#day-to-day)).                                                                                        |

Changing a secret restarts the machine automatically. Changing `fly.toml` needs another `fly deploy --ha=false`.

---

## Day-to-day

- **Update:** `git pull`, then `fly deploy --ha=false`. If an update adds tools, refresh or reconnect the connector in your client so it sees the new tool list.
- **Replace the Garmin key** (before it expires, or after Garmin's reminder email):
  1. On [connect.garmin.com/app/settings/personalApiToken](https://connect.garmin.com/app/settings/personalApiToken), delete the current key, then create a new one. Only one key can exist at a time, so the server stops working until the next two steps are done.
  2. Put the new key in `.env`.
  3. Import it. The machine restarts with the new key.
     - macOS and Linux: `grep '^GARMIN_API_KEY=' .env | fly secrets import`
     - Windows (PowerShell): `Select-String -Path .env -Pattern '^GARMIN_API_KEY=' | ForEach-Object Line | fly secrets import`
- **Pause:** `fly scale count 0`. **Remove everything:** `fly apps destroy <app>`, delete the WorkOS environment, and delete the Garmin key.
- **Costs:** watch usage on [fly.io/dashboard/personal/billing](https://fly.io/dashboard/personal/billing). The monthly allowance is not a spending cap.

## What the server can and cannot tell you

- Every result states its source, time zone, period, coverage and missing metrics. Missing values are `null`, never `0`.
- Heart rate is fetched one day per request, so keep heart rate ranges short.
- Stress has a daily average but no daily maximum or intraday readings through the Personal API.
- Activity details include summary figures and training effect, but no laps.
- What exists depends on what your device records and has synced to Garmin Connect.

See [tools.md](tools.md) for each tool and [garmin-api.md](garmin-api.md) for exactly which Garmin fields are used.
