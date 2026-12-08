import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../..', import.meta.url));

describe('stdio transport', () => {
  it('starts with the mock provider and answers tool calls', async () => {
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: ['--import', 'tsx', 'src/index.ts'],
      cwd: root,
      env: { PATH: process.env.PATH ?? '', GARMIN_PROVIDER: 'mock', TZ: 'Europe/Oslo', LOG_LEVEL: 'error' },
      stderr: 'pipe',
    });
    const client = new Client({ name: 'stdio-test', version: '1.0.0' });
    await client.connect(transport);
    try {
      const { tools } = await client.listTools();
      expect(tools.length).toBe(12);
      const result = await client.callTool({
        name: 'get_hrv',
        arguments: { startDate: '2026-11-01', endDate: '2026-11-07' },
      });
      expect(result.isError).toBeFalsy();
      expect(result.structuredContent).toMatchObject({ source: 'mock', synthetic: true, timezone: 'Europe/Oslo' });
    } finally {
      await client.close();
    }
  });
});
