# Authentication

There are two separate credentials:

1. **Client → this server.** An OAuth 2.1 access token issued by an external authorization server (AS). This server is only a _resource server_. It never sees passwords and never issues tokens.
2. **This server → Garmin.** The owner's Garmin Personal API key, which is exchanged for a 24-hour token. This part is planned; see [garmin-api.md](garmin-api.md).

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

Setup:

1. Create a WorkOS account and an AuthKit environment.
2. Enable dynamic client registration and/or CIMD for MCP clients.
3. Set `AUTH_ISSUER` to your AuthKit domain, for example `https://<subdomain>.authkit.app`. JWKS discovery is automatic, and `AUTH_JWKS_URL=https://<subdomain>.authkit.app/oauth2/jwks` can pin it.
4. Sign in once and copy your **user id** into `AUTH_ALLOWED_SUBJECT`.
5. If the provider asks for redirect URIs, add the one your MCP client documents.

Check the provider's current documentation and pricing before relying on these steps.

**Auth0 note:** the Auth0 Free plan does not support `private_key_jwt`, so CIMD registration fails there for clients that use it.

## Rotation

- **AS signing keys.** These are picked up from JWKS automatically.
- **Your allowlisted subject.** Change `AUTH_ALLOWED_SUBJECT` and restart.
- **Garmin key.** Create a new key in Garmin Connect, then `fly secrets set` it, typing the value at the prompt or piping it from a file so it never lands in shell history. The old key can then be revoked.
