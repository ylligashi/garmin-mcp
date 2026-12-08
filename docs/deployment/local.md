# Local (stdio)

```sh
git clone <repo-url> garmin-mcp && cd garmin-mcp
pnpm install --frozen-lockfile
pnpm build
```

Add the server to any MCP client that supports stdio:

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

In stdio mode no port is opened and no OAuth is needed. The client launches the process and talks to it over stdin and stdout. Logs go to stderr.

To test without a client, run `npx @modelcontextprotocol/inspector node dist/index.js` with the same environment.

**Local HTTP (development only):**

```sh
MCP_TRANSPORT=streamable-http PUBLIC_BASE_URL=http://localhost:8080 \
AUTH_ISSUER=https://<your-issuer> AUTH_ALLOWED_SUBJECT=<your-sub> \
GARMIN_PROVIDER=mock node dist/index.js
```

Plain `http://` is accepted only for `localhost`.

**Upgrade:** `git pull && pnpm install --frozen-lockfile && pnpm build`. **Uninstall:** remove the directory and the client entry.
