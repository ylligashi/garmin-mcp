import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { afterEach, describe, expect, it } from 'vitest';
import { MockGarminProvider } from '../../src/garmin/mock.js';
import { createMcpServer } from '../../src/mcp/server.js';
import { silentLogger } from '../../src/utils/logging.js';
import { makeService, TZ } from '../helpers.js';

let client: Client | undefined;
afterEach(async () => {
  await client?.close();
  client = undefined;
});

async function connect(provider = new MockGarminProvider({ timeZone: TZ })): Promise<Client> {
  const server = createMcpServer({ name: 'garmin-mcp-test', service: makeService(provider), logger: silentLogger });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  client = new Client({ name: 'test-client', version: '1.0.0' });
  await client.connect(clientTransport);
  return client;
}

describe('MCP server (in-memory)', () => {
  it('lists read-only tools with schemas', async () => {
    const c = await connect();
    const { tools } = await c.listTools();
    expect(tools.map((t) => t.name).toSorted()).toEqual([
      'get_activities',
      'get_activity_details',
      'get_body_battery',
      'get_daily_summary',
      'get_fitness_age',
      'get_heart_rate',
      'get_heart_rate_zones',
      'get_hrv',
      'get_hydration',
      'get_menstrual_cycle',
      'get_nutrition',
      'get_sleep',
      'get_sleep_patterns',
      'get_spo2',
      'get_steps',
      'get_stress',
      'get_user_settings',
      'get_vo2_max',
      'get_weekly_summary',
      'get_weight',
      'get_weight_goal',
      'get_wellness_activities',
    ]);
    for (const tool of tools) {
      expect(tool.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
      expect(tool.inputSchema.type).toBe('object');
      expect(tool.outputSchema).toBeDefined();
      expect(tool.description).toMatch(/not medical advice/i);
    }
  });

  it('only registers tools the provider supports', async () => {
    const c = await connect(new MockGarminProvider({ capabilities: ['steps', 'sleep'] }));
    const { tools } = await c.listTools();
    expect(tools.map((t) => t.name).toSorted()).toEqual(['get_sleep', 'get_sleep_patterns', 'get_steps']);
  });

  it('returns structured content for a valid call', async () => {
    const c = await connect();
    const result = await c.callTool({
      name: 'get_steps',
      arguments: { startDate: '2026-11-24', endDate: '2026-11-30' },
    });
    expect(result.isError).toBeFalsy();
    const sc = result.structuredContent as { synthetic: boolean; data: { days: unknown[] } };
    expect(sc.synthetic).toBe(true);
    expect(sc.data.days).toHaveLength(7);
  });

  it('returns tool errors for invalid input instead of throwing', async () => {
    const c = await connect();
    const reversed = await c.callTool({
      name: 'get_steps',
      arguments: { startDate: '2026-11-30', endDate: '2026-11-01' },
    });
    expect(reversed.isError).toBe(true);
    expect(JSON.stringify(reversed.content)).toContain('INVALID_INPUT');

    const malformed = await c.callTool({ name: 'get_sleep', arguments: { date: 'yesterday' } });
    expect(malformed.isError).toBe(true);
  });

  it('reports unknown activities as NOT_FOUND', async () => {
    const c = await connect();
    const result = await c.callTool({ name: 'get_activity_details', arguments: { activityId: 'mock-20261130-9' } });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain('NOT_FOUND');
  });
});
