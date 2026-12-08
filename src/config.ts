import { z } from 'zod';
import { isValidTimeZone } from './utils/dates.js';

const bool = z.enum(['true', 'false', '1', '0']).transform((v) => v === 'true' || v === '1');

const csv = z.string().transform((v) =>
  v
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
);

const optionalString = z
  .string()
  .optional()
  .transform((v) => (v === undefined || v.trim() === '' ? undefined : v.trim()));

const intInRange = (min: number, max: number, fallback: number) =>
  z.coerce.number().int().min(min).max(max).default(fallback);

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  MCP_TRANSPORT: z.enum(['stdio', 'streamable-http']).default('stdio'),
  MCP_SERVER_NAME: z.string().min(1).max(64).default('garmin-mcp'),
  GARMIN_PROVIDER: z.enum(['mock', 'garmin'], {
    error: 'GARMIN_PROVIDER must be "garmin" (Personal API) or "mock" (synthetic data).',
  }),
  GARMIN_API_KEY: optionalString,
  GARMIN_REGION: z.enum(['global', 'cn']).default('global'),
  TZ: z
    .string()
    .default('UTC')
    .refine(isValidTimeZone, { error: 'TZ must be a valid IANA time zone, e.g. Europe/Oslo' }),
  HOST: z.string().default('127.0.0.1'),
  PORT: intInRange(1, 65535, 8080),
  PUBLIC_BASE_URL: optionalString,
  ALLOWED_ORIGINS: csv.default([]),
  AUTH_ISSUER: optionalString,
  AUTH_AUDIENCE: optionalString,
  AUTH_JWKS_URL: optionalString,
  AUTH_ALLOWED_SUBJECT: optionalString.transform((v) => (v ? csv.parse(v) : [])),
  AUTH_REQUIRED_SCOPES: optionalString.transform((v) => (v ? v.split(/[\s,]+/).filter(Boolean) : [])),
  CACHE_ENABLED: bool.default(true),
  CACHE_MAX_ENTRIES: intInRange(1, 100_000, 500),
  CACHE_TTL_SECONDS: z.coerce.number().int().min(0).max(86_400).optional(),
  MAX_RANGE_DAYS: intInRange(1, 366, 90),
  RATE_LIMIT_PER_MINUTE: intInRange(1, 10_000, 120),
  MAX_REQUEST_BYTES: intInRange(1_024, 10_485_760, 65_536),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error', 'silent']).default('info'),
});

export interface AuthConfig {
  issuer: string;
  audience: string;
  jwksUrl: string | undefined;
  allowedSubjects: string[];
  requiredScopes: string[];
}

export interface HttpConfig {
  host: string;
  port: number;
  publicBaseUrl: URL;
  /** Canonical resource identifier of the MCP endpoint (RFC 8707 / RFC 9728). */
  resourceUrl: string;
  allowedOrigins: string[];
  rateLimitPerMinute: number;
  maxRequestBytes: number;
  auth: AuthConfig;
}

export interface AppConfig {
  nodeEnv: 'development' | 'production' | 'test';
  transport: 'stdio' | 'streamable-http';
  serverName: string;
  provider: 'mock' | 'garmin';
  /** Present only for the garmin provider. Never log it. */
  garmin: { apiKey: string; region: 'global' | 'cn' } | undefined;
  timeZone: string;
  maxRangeDays: number;
  cache: { enabled: boolean; maxEntries: number; ttlOverrideSeconds: number | undefined };
  logLevel: 'debug' | 'info' | 'warn' | 'error' | 'silent';
  /** Present only for the streamable-http transport. */
  http: HttpConfig | undefined;
}

export class ConfigError extends Error {
  constructor(readonly issues: string[]) {
    super(`Invalid configuration:\n${issues.map((i) => `  - ${i}`).join('\n')}`);
    this.name = 'ConfigError';
  }
}

function isLoopback(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]';
}

/**
 * Validates the environment. Fails closed: the remote transport refuses to
 * start without a complete authorization configuration. There is no
 * anonymous remote mode.
 */
export function loadConfig(env: Record<string, string | undefined> = process.env): AppConfig {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    throw new ConfigError(parsed.error.issues.map((i) => `${i.path.join('.') || 'env'}: ${i.message}`));
  }
  const e = parsed.data;
  if (e.GARMIN_PROVIDER === 'garmin' && !e.GARMIN_API_KEY) {
    throw new ConfigError(['GARMIN_API_KEY is required when GARMIN_PROVIDER=garmin.']);
  }
  const base: AppConfig = {
    nodeEnv: e.NODE_ENV,
    transport: e.MCP_TRANSPORT,
    serverName: e.MCP_SERVER_NAME,
    provider: e.GARMIN_PROVIDER,
    garmin:
      e.GARMIN_PROVIDER === 'garmin' && e.GARMIN_API_KEY
        ? { apiKey: e.GARMIN_API_KEY, region: e.GARMIN_REGION }
        : undefined,
    timeZone: e.TZ,
    maxRangeDays: e.MAX_RANGE_DAYS,
    cache: { enabled: e.CACHE_ENABLED, maxEntries: e.CACHE_MAX_ENTRIES, ttlOverrideSeconds: e.CACHE_TTL_SECONDS },
    logLevel: e.LOG_LEVEL,
    http: undefined,
  };
  if (e.MCP_TRANSPORT === 'stdio') return base;

  const issues: string[] = [];
  let publicBaseUrl: URL | undefined;
  if (!e.PUBLIC_BASE_URL) {
    issues.push('PUBLIC_BASE_URL is required for streamable-http.');
  } else {
    try {
      publicBaseUrl = new URL(e.PUBLIC_BASE_URL);
      if (publicBaseUrl.protocol !== 'https:' && !isLoopback(publicBaseUrl.hostname)) {
        issues.push('PUBLIC_BASE_URL must use https (http is allowed only for localhost).');
      }
      if (publicBaseUrl.search || publicBaseUrl.hash)
        issues.push('PUBLIC_BASE_URL must not contain a query or fragment.');
    } catch {
      issues.push('PUBLIC_BASE_URL is not a valid URL.');
    }
  }
  if (!e.AUTH_ISSUER) issues.push('AUTH_ISSUER is required for streamable-http.');
  else if (!e.AUTH_ISSUER.startsWith('https://')) issues.push('AUTH_ISSUER must be an https URL.');
  if (e.AUTH_JWKS_URL && !e.AUTH_JWKS_URL.startsWith('https://')) issues.push('AUTH_JWKS_URL must be an https URL.');
  if (e.AUTH_ALLOWED_SUBJECT.length === 0) {
    issues.push('AUTH_ALLOWED_SUBJECT is required for streamable-http (the subject claim of your own account).');
  }
  for (const origin of e.ALLOWED_ORIGINS) {
    try {
      if (new URL(origin).origin !== origin) issues.push(`ALLOWED_ORIGINS entry "${origin}" must be a bare origin.`);
    } catch {
      issues.push(`ALLOWED_ORIGINS entry "${origin}" is not a valid origin.`);
    }
  }
  if (issues.length > 0 || !publicBaseUrl || !e.AUTH_ISSUER) throw new ConfigError(issues);

  const baseHref = publicBaseUrl.href.replace(/\/+$/, '');
  const resourceUrl = `${baseHref}/mcp`;
  return {
    ...base,
    http: {
      host: e.HOST,
      port: e.PORT,
      publicBaseUrl,
      resourceUrl,
      allowedOrigins: e.ALLOWED_ORIGINS,
      rateLimitPerMinute: e.RATE_LIMIT_PER_MINUTE,
      maxRequestBytes: e.MAX_REQUEST_BYTES,
      auth: {
        issuer: e.AUTH_ISSUER,
        audience: e.AUTH_AUDIENCE ?? resourceUrl,
        jwksUrl: e.AUTH_JWKS_URL,
        allowedSubjects: e.AUTH_ALLOWED_SUBJECT,
        requiredScopes: e.AUTH_REQUIRED_SCOPES,
      },
    },
  };
}
