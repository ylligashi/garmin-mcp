import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { beforeAll, describe, expect, it } from 'vitest';
import { createAuthGate } from '../../src/auth/middleware.js';
import { JwtAccessTokenVerifier } from '../../src/auth/verifier.js';
import { loadConfig, type HttpConfig } from '../../src/config.js';
import { createHttpApp } from '../../src/mcp/http.js';
import { createMcpServer } from '../../src/mcp/server.js';
import { createLogger, silentLogger } from '../../src/utils/logging.js';
import { ISSUER, makeKeys, makeService, RESOURCE, SUBJECT, type TestKeys } from '../helpers.js';

const BASE = 'https://garmin.example.test';
let keys: TestKeys;
const logLines: string[] = [];

function buildApp(env: Record<string, string> = {}) {
  const config = loadConfig({
    GARMIN_PROVIDER: 'mock',
    MCP_TRANSPORT: 'streamable-http',
    PUBLIC_BASE_URL: BASE,
    AUTH_ISSUER: ISSUER,
    AUTH_ALLOWED_SUBJECT: SUBJECT,
    AUTH_REQUIRED_SCOPES: 'garmin:read',
    ALLOWED_ORIGINS: 'https://client.example.test',
    MAX_REQUEST_BYTES: '4096',
    ...env,
  });
  const http = config.http as HttpConfig;
  const logger = createLogger('debug', (l) => logLines.push(l));
  const verifier = new JwtAccessTokenVerifier({ config: http.auth, logger, getKey: keys.getKey });
  const gate = createAuthGate(http, verifier);
  const service = makeService();
  return createHttpApp({
    config: http,
    gate,
    logger,
    createServer: () => createMcpServer({ name: 'test', service, logger: silentLogger }),
  });
}

const initBody = JSON.stringify({
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } },
});

function post(app: ReturnType<typeof buildApp>, headers: Record<string, string>, body = initBody) {
  return app.request(`${BASE}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers },
    body,
  });
}

beforeAll(async () => {
  keys = await makeKeys();
});

describe('HTTP transport', () => {
  it('serves a minimal public health check', async () => {
    const res = await buildApp().request('/health');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 'ok' });
  });

  it('serves RFC 9728 protected resource metadata', async () => {
    const app = buildApp();
    for (const path of ['/.well-known/oauth-protected-resource/mcp', '/.well-known/oauth-protected-resource']) {
      const res = await app.request(`${BASE}${path}`);
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({
        resource: RESOURCE,
        authorization_servers: [ISSUER],
        scopes_supported: ['garmin:read'],
      });
    }
  });

  it('rejects missing tokens with a WWW-Authenticate challenge', async () => {
    const res = await post(buildApp(), {});
    expect(res.status).toBe(401);
    const challenge = res.headers.get('www-authenticate') ?? '';
    expect(challenge).toMatch(/^Bearer /);
    expect(challenge).toContain(
      'resource_metadata="https://garmin.example.test/.well-known/oauth-protected-resource/mcp"',
    );
  });

  it.each([
    ['expired', () => keys.sign({ exp: Math.floor(Date.now() / 1000) - 600 })],
    ['wrong audience', () => keys.sign({ aud: 'https://other.example.test/mcp' })],
    ['wrong issuer', () => keys.sign({ iss: 'https://attacker.example.test' })],
    ['wrong subject', () => keys.sign({ sub: 'someone_else' })],
    ['wrong signing key', () => keys.sign({}, { key: keys.otherKey })],
    ['garbage', () => Promise.resolve('not-a-jwt')],
  ])('rejects %s tokens with 401', async (_name, token) => {
    const res = await post(buildApp(), { authorization: `Bearer ${await token()}` });
    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate')).toContain('invalid_token');
  });

  it('rejects tokens without the required scope with 403', async () => {
    const res = await post(buildApp(), { authorization: `Bearer ${await keys.sign({ scope: 'profile' })}` });
    expect(res.status).toBe(403);
    expect(res.headers.get('www-authenticate')).toContain('insufficient_scope');
  });

  it('rejects disallowed Origin and Host headers', async () => {
    const token = await keys.sign({});
    const app = buildApp();
    const badOrigin = await post(app, { authorization: `Bearer ${token}`, origin: 'https://attacker.example.test' });
    expect(badOrigin.status).toBe(403);
    const badHost = await app.request('http://attacker.example.test/mcp', { method: 'POST', body: initBody });
    expect(badHost.status).toBe(403);
  });

  it('enforces the request body limit', async () => {
    const res = await post(buildApp(), { authorization: `Bearer ${await keys.sign({})}` }, 'x'.repeat(10_000));
    expect(res.status).toBe(413);
  });

  it('rate limits per client', async () => {
    const app = buildApp({ RATE_LIMIT_PER_MINUTE: '2' });
    const hit = () =>
      app.request(`${BASE}/.well-known/oauth-protected-resource`, { headers: { 'fly-client-ip': '203.0.113.9' } });
    expect((await hit()).status).toBe(200);
    expect((await hit()).status).toBe(200);
    const limited = await hit();
    expect(limited.status).toBe(429);
    expect(limited.headers.get('retry-after')).toBeTruthy();
  });

  it('returns 405 for authenticated non-POST requests', async () => {
    const res = await buildApp().request(`${BASE}/mcp`, {
      headers: { authorization: `Bearer ${await keys.sign({})}` },
    });
    expect(res.status).toBe(405);
  });

  it('serves a full MCP session with a valid token and never logs secrets', async () => {
    const app = buildApp();
    const token = await keys.sign({});
    logLines.length = 0;
    const transport = new StreamableHTTPClientTransport(new URL(`${BASE}/mcp`), {
      requestInit: { headers: { authorization: `Bearer ${token}`, origin: 'https://client.example.test' } },
      fetch: async (input, init) => app.fetch(new Request(input, init)),
    });
    const client = new Client({ name: 'http-test', version: '1.0.0' });
    await client.connect(transport);
    const { tools } = await client.listTools();
    expect(tools.length).toBe(10);
    const result = await client.callTool({ name: 'get_daily_summary', arguments: { date: '2026-11-30' } });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({ synthetic: true, period: { startDate: '2026-11-30' } });
    await client.close();
    expect(logLines.join('\n')).not.toContain(token);
  });
});
