import { OAuthError, type AuthInfo, type OAuthTokenVerifier } from '@modelcontextprotocol/server';
import { createRemoteJWKSet, errors as joseErrors, jwtVerify, type JWTPayload, type JWTVerifyGetKey } from 'jose';
import type { AuthConfig } from '../config.js';
import type { Logger } from '../utils/logging.js';

const ALGORITHMS = ['RS256', 'RS384', 'RS512', 'PS256', 'PS384', 'PS512', 'ES256', 'ES384', 'ES512', 'EdDSA'];

const invalid = (message: string): OAuthError => new OAuthError('invalid_token', message);

function scopesOf(payload: JWTPayload): string[] {
  const { scope, scp } = payload as { scope?: unknown; scp?: unknown };
  if (typeof scope === 'string') return scope.split(' ').filter(Boolean);
  if (Array.isArray(scp)) return scp.filter((s): s is string => typeof s === 'string');
  if (typeof scp === 'string') return scp.split(' ').filter(Boolean);
  return [];
}

/**
 * Discovers the authorization server's jwks_uri via RFC 8414, falling back to
 * OpenID Connect discovery. Only the configured issuer is trusted.
 */
export async function discoverJwksUri(issuer: string, fetchImpl: typeof fetch = fetch): Promise<string> {
  const base = issuer.replace(/\/+$/, '');
  const url = new URL(issuer);
  const path = url.pathname.replace(/\/+$/, '');
  const candidates = [
    `${url.origin}/.well-known/oauth-authorization-server${path}`,
    `${base}/.well-known/openid-configuration`,
  ];
  for (const candidate of candidates) {
    try {
      const res = await fetchImpl(candidate, {
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) continue;
      const meta = (await res.json()) as { issuer?: unknown; jwks_uri?: unknown };
      if (typeof meta.jwks_uri !== 'string' || !meta.jwks_uri.startsWith('https://')) continue;
      if (typeof meta.issuer === 'string' && meta.issuer.replace(/\/+$/, '') !== base) continue;
      return meta.jwks_uri;
    } catch {
      // try next candidate
    }
  }
  throw new Error('Could not discover jwks_uri from AUTH_ISSUER. Set AUTH_JWKS_URL explicitly.');
}

export interface JwtVerifierOptions {
  config: AuthConfig;
  logger: Logger;
  /** Override key resolution (tests). */
  getKey?: JWTVerifyGetKey;
  fetch?: typeof fetch;
  clockToleranceSeconds?: number;
}

/**
 * Validates JWT access tokens issued by the configured authorization server:
 * signature (JWKS), issuer, audience (this resource), expiry/not-before,
 * and an immutable subject allowlist. Scopes are checked by the bearer gate.
 * Opaque tokens are not supported.
 */
export class JwtAccessTokenVerifier implements OAuthTokenVerifier {
  private keyPromise: Promise<JWTVerifyGetKey> | undefined;

  constructor(private readonly options: JwtVerifierOptions) {}

  private key(): Promise<JWTVerifyGetKey> {
    if (this.options.getKey) return Promise.resolve(this.options.getKey);
    this.keyPromise ??= (async () => {
      const uri =
        this.options.config.jwksUrl ?? (await discoverJwksUri(this.options.config.issuer, this.options.fetch));
      return createRemoteJWKSet(new URL(uri), { timeoutDuration: 10_000, cooldownDuration: 30_000 });
    })().catch((error: unknown) => {
      this.keyPromise = undefined; // allow retry on next request
      throw error;
    });
    return this.keyPromise;
  }

  async verifyAccessToken(token: string): Promise<AuthInfo> {
    const { config, logger } = this.options;
    let getKey: JWTVerifyGetKey;
    try {
      getKey = await this.key();
    } catch (error) {
      logger.error('authorization server key discovery failed', { error });
      throw new OAuthError('server_error', 'Token verification is temporarily unavailable.');
    }

    let payload: JWTPayload;
    try {
      ({ payload } = await jwtVerify(token, getKey, {
        issuer: config.issuer,
        audience: config.audience,
        algorithms: ALGORITHMS,
        clockTolerance: this.options.clockToleranceSeconds ?? 30,
        requiredClaims: ['exp', 'sub'],
      }));
    } catch (error) {
      if (error instanceof joseErrors.JWTExpired) throw invalid('Token has expired');
      if (error instanceof joseErrors.JWKSTimeout) {
        logger.error('JWKS fetch timed out');
        throw new OAuthError('server_error', 'Token verification is temporarily unavailable.');
      }
      logger.info('access token rejected', { reason: error instanceof joseErrors.JOSEError ? error.code : 'invalid' });
      throw invalid('Invalid access token');
    }

    if (!payload.sub || !config.allowedSubjects.includes(payload.sub)) {
      logger.warn('access token subject not allowlisted');
      throw invalid('Token subject is not authorized for this server');
    }

    const clientId =
      (typeof payload.client_id === 'string' && payload.client_id) ||
      (typeof payload.azp === 'string' && payload.azp) ||
      'unknown';

    return {
      token,
      clientId,
      scopes: scopesOf(payload),
      expiresAt: payload.exp as number,
      extra: { subject: payload.sub },
    };
  }
}
