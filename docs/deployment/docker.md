# Docker

The image is multi-stage. The runtime uses Node 24 slim and contains production dependencies only. It runs as the non-root `node` user, defaults to `MCP_TRANSPORT=streamable-http` on `0.0.0.0:8080`, and includes a `/health` check. No secrets are baked into any layer.

## Compose (local)

```sh
cp .env.example .env && chmod 600 .env   # then edit .env
docker compose up -d --build
curl http://127.0.0.1:8080/health
```

`docker-compose.yml` binds to `127.0.0.1` only and runs read-only, with no capabilities and `no-new-privileges`.

**Any remote Docker host must sit behind HTTPS** (for example a reverse proxy with TLS), and `PUBLIC_BASE_URL` must be that https origin. The server refuses to start in remote mode without OAuth settings.

## Prebuilt images

After the first release, multi-arch images (linux/amd64, linux/arm64) are published to `ghcr.io/<owner>/garmin-mcp:<version>`. Pin a version or digest rather than `latest`.

**Upgrade:** pull the new tag and `docker compose up -d`. **Rollback:** go back to the previous tag. **Uninstall:** `docker compose down --rmi local`, then delete `.env`.
