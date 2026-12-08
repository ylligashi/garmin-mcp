# Authentication

There are two separate credentials:

1. **Client → this server.** An OAuth 2.1 access token issued by an external authorization server (AS). This server is only a _resource server_. It never sees passwords and never issues tokens.
2. **This server → Garmin.** The owner's Garmin Personal API key, which is exchanged for a 24-hour token; see [garmin-api.md](garmin-api.md).

Neither credential is ever passed through to the other side.

## What the server checks

For every request to `POST /mcp`:

- `Authorization: Bearer <JWT>` must be present.
- The signature is checked with the issuer's JWKS, using asymmetric algorithms only.
- `iss` must equal `AUTH_ISSUER`.
- `aud` must contain `AUTH_AUDIENCE`, which defaults to `PUBLIC_BASE_URL/mcp`.
- `exp` must be in the future, and `sub` must be present.
- `sub` must appear in `AUTH_ALLOWED_SUBJECT`, so that only you get in even if the AS has other users.
- When `AUTH_REQUIRED_SCOPES` is set, the token must include those scopes; otherwise the response is 403 `insufficient_scope`.

Discovery: `GET /.well-known/oauth-protected-resource/mcp` returns RFC 9728 metadata naming the AS. Clients follow it automatically after a 401.

## Recommended AS: WorkOS AuthKit

AuthKit is free up to 1M MAU and supports what current remote MCP clients need:

- CIMD client registration, including clients whose metadata document uses `private_key_jwt`;
- dynamic client registration;
- PKCE S256;
- a `resource` indicator that becomes `aud`.

Setup (dashboard names as documented by WorkOS, checked 2026-12-08):

1. Create a WorkOS account. Use the **Staging** environment while testing.
2. Under **Connect → Configuration**, turn on **Client ID Metadata Document (CIMD)**. Also turn on **Dynamic Client Registration** if your MCP client does not support CIMD yet.
3. Add a **Resource Indicator** equal to this server's MCP endpoint, `https://<app>.fly.dev/mcp`, and mark it **Set as default** so that clients which omit `resource` still get the right `aud`. It must equal `AUTH_AUDIENCE`, which defaults to `PUBLIC_BASE_URL/mcp`. Without a resource indicator, WorkOS issues tokens whose `aud` is the environment's client ID, and this server rejects them.
4. Set `AUTH_ISSUER` to your AuthKit domain, for example `https://<subdomain>.authkit.app`. Confirm it at `https://<subdomain>.authkit.app/.well-known/oauth-authorization-server`. JWKS discovery is automatic; `AUTH_JWKS_URL=https://<subdomain>.authkit.app/oauth2/jwks` pins it.
5. Sign up once through AuthKit with your own email address, then copy your user id (`user_…`, shown on your user under **Users**) into `AUTH_ALLOWED_SUBJECT`. Anyone else who signs up is rejected by this allowlist.

Check the provider's current documentation and pricing before relying on these steps.

**Auth0 note:** the Auth0 Free plan does not support `private_key_jwt`, so CIMD registration fails there for clients that use it.

## Rotation

- **AS signing keys.** These are picked up from JWKS automatically.
- **Your allowlisted subject.** Change `AUTH_ALLOWED_SUBJECT` and restart.
- **Garmin key.** Create a new key in Garmin Connect, then `fly secrets set` it, typing the value at the prompt or piping it from a file so it never lands in shell history. The old key can then be revoked.
