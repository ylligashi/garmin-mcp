import { createMcpHandler, validateHostHeader, type McpServer } from '@modelcontextprotocol/server';
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import type { AuthGate } from '../auth/middleware.js';
import type { HttpConfig } from '../config.js';
import type { Logger } from '../utils/logging.js';

export interface HttpAppDeps {
  config: HttpConfig;
  gate: AuthGate;
  createServer: () => McpServer;
  logger: Logger;
  now?: () => number;
}

/** Fixed-window limiter keyed by client address. In-memory; resets on restart. */
export class RateLimiter {
  private readonly windows = new Map<string, { start: number; count: number }>();

  constructor(
    private readonly limit: number,
    private readonly windowMs = 60_000,
    private readonly now: () => number = Date.now,
  ) {}

  /** Returns seconds to wait if limited, otherwise 0. */
  hit(key: string): number {
    const t = this.now();
    const w = this.windows.get(key);
    if (!w || t - w.start >= this.windowMs) {
      if (this.windows.size > 10_000) this.windows.clear(); // bound memory
      this.windows.set(key, { start: t, count: 1 });
      return 0;
    }
    w.count++;
    return w.count > this.limit ? Math.ceil((w.start + this.windowMs - t) / 1000) : 0;
  }
}

function clientKey(c: { req: { header: (name: string) => string | undefined } }): string {
  // Fly.io sets Fly-Client-IP; otherwise fall back to a single shared bucket.
  return c.req.header('fly-client-ip') ?? c.req.header('x-real-ip') ?? 'shared';
}

function jsonError(
  status: 400 | 403 | 404 | 405 | 413 | 429,
  error: string,
  message: string,
  headers: Record<string, string> = {},
): Response {
  return Response.json(
    { error, error_description: message },
    { status, headers: { 'cache-control': 'no-store', ...headers } },
  );
}

/**
 * Remote Streamable HTTP surface:
 *   GET  /health                                  minimal liveness, public
 *   GET  /.well-known/oauth-protected-resource[/mcp]  RFC 9728 metadata, public
 *   POST /mcp                                     MCP endpoint, bearer-protected
 */
export function createHttpApp({ config, gate, createServer, logger, now }: HttpAppDeps): Hono {
  const app = new Hono();
  const limiter = new RateLimiter(config.rateLimitPerMinute, 60_000, now);
  const allowedHost = config.publicBaseUrl.hostname;
  const allowedOrigins = new Set(config.allowedOrigins);
  const handler = createMcpHandler(createServer, {
    legacy: 'stateless',
    responseMode: 'json',
    maxRequestBodySize: config.maxRequestBytes,
    onerror: (error) => logger.error('mcp handler error', { error: error.name }),
  });

  app.get('/health', (c) => c.json({ status: 'ok' }, 200, { 'cache-control': 'no-store' }));

  // Host and Origin validation (DNS rebinding protection) for everything else.
  app.use('*', async (c, next) => {
    if (c.req.path === '/health') return next();
    const host = validateHostHeader(c.req.header('host') ?? new URL(c.req.url).host, [allowedHost]);
    if (!host.ok) return jsonError(403, 'forbidden', 'Host not allowed.');
    const origin = c.req.header('origin');
    if (origin !== undefined && !allowedOrigins.has(origin)) return jsonError(403, 'forbidden', 'Origin not allowed.');
    const wait = limiter.hit(clientKey(c));
    if (wait > 0) return jsonError(429, 'rate_limited', 'Too many requests.', { 'retry-after': String(wait) });
    return next();
  });

  const metadata = (c: Context) => c.json(gate.metadata, 200, { 'cache-control': 'public, max-age=300' });
  const metadataPath = new URL(gate.resourceMetadataUrl).pathname;
  app.get(metadataPath, metadata);
  if (metadataPath !== '/.well-known/oauth-protected-resource')
    app.get('/.well-known/oauth-protected-resource', metadata);

  app.use(
    '/mcp',
    bodyLimit({
      maxSize: config.maxRequestBytes,
      onError: () => jsonError(413, 'payload_too_large', 'Request body too large.'),
    }),
  );

  app.all('/mcp', async (c) => {
    // Authenticate before any MCP processing or tool execution.
    const auth = await gate.authenticate(c.req.raw);
    if (auth instanceof Response) return auth;
    if (c.req.method !== 'POST') return jsonError(405, 'method_not_allowed', 'Use POST.', { allow: 'POST' });
    const response = await handler.fetch(c.req.raw, { authInfo: auth });
    const headers = new Headers(response.headers);
    headers.set('cache-control', 'no-store');
    return new Response(response.body, { status: response.status, headers });
  });

  app.notFound(() => jsonError(404, 'not_found', 'Not found.'));
  app.onError((error) => {
    logger.error('unhandled http error', { error: error.name });
    return Response.json({ error: 'server_error' }, { status: 500 });
  });

  return app;
}
