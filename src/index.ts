#!/usr/bin/env node
import { serve } from '@hono/node-server';
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { createHealthService, createProvider } from './app.js';
import { createAuthGate } from './auth/middleware.js';
import { JwtAccessTokenVerifier } from './auth/verifier.js';
import { ConfigError, loadConfig } from './config.js';
import { createHttpApp } from './mcp/http.js';
import { createMcpServer } from './mcp/server.js';
import { createLogger } from './utils/logging.js';

async function main(): Promise<void> {
  let config;
  try {
    config = loadConfig();
  } catch (error) {
    if (error instanceof ConfigError) {
      process.stderr.write(`${error.message}\n`);
      process.exit(78); // EX_CONFIG
    }
    throw error;
  }

  const logger = createLogger(config.logLevel);
  const service = createHealthService(config, createProvider(config, logger));
  const createServer = () => createMcpServer({ name: config.serverName, service, logger });

  if (config.transport === 'stdio' || !config.http) {
    // stdio: protocol on stdin/stdout, logs on stderr, no network listener.
    const server = createServer();
    await server.connect(new StdioServerTransport());
    logger.info('garmin-mcp started', { transport: 'stdio', provider: config.provider });
    return;
  }

  const http = config.http;
  const verifier = new JwtAccessTokenVerifier({ config: http.auth, logger });
  const gate = createAuthGate(http, verifier);
  const app = createHttpApp({ config: http, gate, createServer, logger });
  const server = serve({ fetch: app.fetch, hostname: http.host, port: http.port }, (info) => {
    logger.info('garmin-mcp started', {
      transport: 'streamable-http',
      provider: config.provider,
      port: info.port,
      resource: http.resourceUrl,
    });
  });

  const shutdown = (signal: string): void => {
    logger.info('shutting down', { signal });
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 10_000).unref();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

main().catch((error: unknown) => {
  process.stderr.write(`Fatal: ${error instanceof Error ? error.message : 'unknown error'}\n`);
  process.exit(1);
});
