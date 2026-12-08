import {
  bearerAuthChallengeResponse,
  getOAuthProtectedResourceMetadataUrl,
  verifyBearerToken,
  type AuthInfo,
  type OAuthProtectedResourceMetadata,
  type OAuthTokenVerifier,
} from '@modelcontextprotocol/server';
import type { HttpConfig } from '../config.js';

export interface AuthGate {
  /** Resolves to verified auth info, or a ready-to-send 401/403 response. */
  authenticate(request: Request): Promise<AuthInfo | Response>;
  resourceMetadataUrl: string;
  metadata: OAuthProtectedResourceMetadata;
}

export function createAuthGate(config: HttpConfig, verifier: OAuthTokenVerifier): AuthGate {
  const resourceMetadataUrl = getOAuthProtectedResourceMetadataUrl(new URL(config.resourceUrl));
  const requiredScopes = config.auth.requiredScopes;
  const metadata: OAuthProtectedResourceMetadata = {
    resource: config.resourceUrl,
    authorization_servers: [config.auth.issuer],
    bearer_methods_supported: ['header'],
    resource_name: 'Garmin MCP (self-hosted)',
    ...(requiredScopes.length > 0 ? { scopes_supported: requiredScopes } : {}),
  };

  return {
    resourceMetadataUrl,
    metadata,
    async authenticate(request) {
      try {
        return await verifyBearerToken(request.headers.get('authorization'), {
          verifier,
          requiredScopes,
          resourceMetadataUrl,
        });
      } catch (error) {
        return bearerAuthChallengeResponse(error, { requiredScopes, resourceMetadataUrl });
      }
    },
  };
}
