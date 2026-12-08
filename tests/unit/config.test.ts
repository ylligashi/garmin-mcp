import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from '../../src/config.js';

const remote = {
  GARMIN_PROVIDER: 'mock',
  MCP_TRANSPORT: 'streamable-http',
  PUBLIC_BASE_URL: 'https://garmin.example.test',
  AUTH_ISSUER: 'https://auth.example.test',
  AUTH_ALLOWED_SUBJECT: 'user_123',
};

function issues(env: Record<string, string>): string[] {
  try {
    loadConfig(env);
  } catch (error) {
    if (error instanceof ConfigError) return error.issues;
    throw error;
  }
  return [];
}

describe('loadConfig', () => {
  it('defaults to stdio with safe values', () => {
    const c = loadConfig({ GARMIN_PROVIDER: 'mock' });
    expect(c.transport).toBe('stdio');
    expect(c.timeZone).toBe('UTC');
    expect(c.http).toBeUndefined();
    expect(c.maxRangeDays).toBe(90);
    expect(c.cache).toEqual({ enabled: true, maxEntries: 500, ttlOverrideSeconds: undefined });
  });

  it('requires an explicit provider', () => {
    expect(issues({})).toEqual([expect.stringContaining('GARMIN_PROVIDER')]);
  });

  it('requires an API key for the garmin provider and keeps it out of errors', () => {
    expect(issues({ GARMIN_PROVIDER: 'garmin' })).toEqual([expect.stringContaining('GARMIN_API_KEY')]);
    expect(issues({ GARMIN_PROVIDER: 'garmin', GARMIN_API_KEY: '   ' })).toEqual([
      expect.stringContaining('GARMIN_API_KEY'),
    ]);
    const c = loadConfig({ GARMIN_PROVIDER: 'garmin', GARMIN_API_KEY: 'synthetic-test-key' });
    expect(c.provider).toBe('garmin');
    expect(c.garmin).toEqual({ apiKey: 'synthetic-test-key', region: 'global' });
    expect(loadConfig({ GARMIN_PROVIDER: 'mock', GARMIN_API_KEY: 'synthetic-test-key' }).garmin).toBeUndefined();
    expect(issues({ GARMIN_PROVIDER: 'garmin', GARMIN_API_KEY: 'k', GARMIN_REGION: 'eu' })).toHaveLength(1);
  });

  it('rejects invalid time zones', () => {
    expect(issues({ GARMIN_PROVIDER: 'mock', TZ: 'Not/AZone' })).toEqual([expect.stringContaining('IANA')]);
    expect(loadConfig({ GARMIN_PROVIDER: 'mock', TZ: 'America/Chicago' }).timeZone).toBe('America/Chicago');
  });

  it('fails closed when remote auth settings are missing', () => {
    const found = issues({ GARMIN_PROVIDER: 'mock', MCP_TRANSPORT: 'streamable-http' });
    expect(found).toEqual(
      expect.arrayContaining([
        expect.stringContaining('PUBLIC_BASE_URL'),
        expect.stringContaining('AUTH_ISSUER'),
        expect.stringContaining('AUTH_ALLOWED_SUBJECT'),
      ]),
    );
  });

  it('requires https for public URLs except localhost', () => {
    expect(issues({ ...remote, PUBLIC_BASE_URL: 'http://garmin.example.test' })).toEqual([
      expect.stringContaining('https'),
    ]);
    expect(issues({ ...remote, AUTH_ISSUER: 'http://auth.example.test' })).toEqual([expect.stringContaining('https')]);
    expect(issues({ ...remote, PUBLIC_BASE_URL: 'http://localhost:8080' })).toEqual([]);
  });

  it('derives the resource URL and audience from PUBLIC_BASE_URL', () => {
    const c = loadConfig({
      ...remote,
      PUBLIC_BASE_URL: 'https://garmin.example.test/',
      AUTH_REQUIRED_SCOPES: 'garmin:read openid',
    });
    expect(c.http?.resourceUrl).toBe('https://garmin.example.test/mcp');
    expect(c.http?.auth.audience).toBe('https://garmin.example.test/mcp');
    expect(c.http?.auth.requiredScopes).toEqual(['garmin:read', 'openid']);
    expect(c.http?.host).toBe('127.0.0.1');
  });

  it('validates numeric limits and origins', () => {
    expect(issues({ GARMIN_PROVIDER: 'mock', MAX_RANGE_DAYS: '0' }).length).toBe(1);
    expect(issues({ GARMIN_PROVIDER: 'mock', PORT: 'abc' }).length).toBe(1);
    expect(issues({ ...remote, ALLOWED_ORIGINS: 'https://ok.test,https://bad.test/path' })).toEqual([
      expect.stringContaining('bare origin'),
    ]);
  });

  it('does not echo secret values in errors', () => {
    try {
      loadConfig({ GARMIN_PROVIDER: 'nope-secret-value' });
    } catch (error) {
      expect(String(error)).not.toContain('nope-secret-value');
    }
  });
});
