import { exportJWK, generateKeyPair, SignJWT, createLocalJWKSet, type JWTVerifyGetKey, type CryptoKey } from 'jose';
import { MemoryCache } from '../src/cache/memory.js';
import type { GarminProvider } from '../src/garmin/provider.js';
import { MockGarminProvider } from '../src/garmin/mock.js';
import { HealthService } from '../src/services/health.js';

/** 2026-12-01 12:00 UTC (13:00 in Europe/Oslo). */
export const FIXED_NOW = new Date('2026-12-01T12:00:00Z');
export const TZ = 'Europe/Oslo';

export function makeService(
  provider: GarminProvider = new MockGarminProvider({ timeZone: TZ }),
  overrides: { maxRangeDays?: number; cacheEnabled?: boolean; now?: () => Date } = {},
): HealthService {
  return new HealthService({
    provider,
    cache: new MemoryCache({ enabled: overrides.cacheEnabled ?? true, maxEntries: 100 }),
    timeZone: TZ,
    maxRangeDays: overrides.maxRangeDays ?? 90,
    now: overrides.now ?? (() => FIXED_NOW),
  });
}

export interface TestKeys {
  getKey: JWTVerifyGetKey;
  sign: (claims: Record<string, unknown>, opts?: { expiresIn?: string | number; key?: CryptoKey }) => Promise<string>;
  otherKey: CryptoKey;
}

export const ISSUER = 'https://auth.example.test';
export const RESOURCE = 'https://garmin.example.test/mcp';
export const SUBJECT = 'user_123';

/** Generates an ES256 signing key, a local JWKS, and a signer with sane defaults. */
export async function makeKeys(): Promise<TestKeys> {
  const { publicKey, privateKey } = await generateKeyPair('ES256');
  const other = await generateKeyPair('ES256');
  const jwk = { ...(await exportJWK(publicKey)), kid: 'test', alg: 'ES256', use: 'sig' };
  const getKey = createLocalJWKSet({ keys: [jwk] });
  const sign: TestKeys['sign'] = async (claims, opts = {}) => {
    const jwt = new SignJWT({ scope: 'garmin:read', ...claims })
      .setProtectedHeader({ alg: 'ES256', kid: 'test', typ: 'at+jwt' })
      .setIssuedAt();
    if (!('iss' in claims)) jwt.setIssuer(ISSUER);
    if (!('aud' in claims)) jwt.setAudience(RESOURCE);
    if (!('sub' in claims)) jwt.setSubject(SUBJECT);
    if (!('exp' in claims)) jwt.setExpirationTime(opts.expiresIn ?? '5m');
    return jwt.sign(opts.key ?? privateKey);
  };
  return { getKey, sign, otherKey: other.privateKey };
}
