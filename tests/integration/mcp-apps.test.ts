import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { Script } from 'node:vm';
import { afterEach, describe, expect, it } from 'vitest';
import { MockGarminProvider } from '../../src/garmin/mock.js';
import { APP_MIME_TYPE, APPS_SDK_MIME_TYPE, appHtml, VIEW_FOR_TOOL } from '../../src/mcp/apps.js';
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

function inlineScript(html: string): string {
  const match = /<script>([\s\S]*)<\/script>/.exec(html);
  if (!match?.[1]) throw new Error('no inline script');
  return match[1];
}

describe('MCP Apps cards', () => {
  it('links every tool to a registered card resource', async () => {
    const c = await connect();
    const { tools } = await c.listTools();
    const { resources } = await c.listResources();
    const uris = new Set(resources.map((r) => r.uri));
    for (const tool of tools) {
      const uri = (tool._meta as { ui?: { resourceUri?: string } } | undefined)?.ui?.resourceUri;
      expect(uri, tool.name).toMatch(/^ui:\/\/garmin\/[a-z0-9-]+-v\d+\.html$/);
      expect(uris.has(uri as string), tool.name).toBe(true);
      const sdkUri = (tool._meta as Record<string, unknown> | undefined)?.['openai/outputTemplate'];
      expect(sdkUri, tool.name).toMatch(/^ui:\/\/garmin\/[a-z0-9-]+-v\d+\.sdk\.html$/);
      expect(uris.has(sdkUri as string), tool.name).toBe(true);
    }
    for (const r of resources) {
      expect(r.mimeType).toBe(r.uri.endsWith('.sdk.html') ? APPS_SDK_MIME_TYPE : APP_MIME_TYPE);
    }
  });

  it('only registers cards for tools the provider supports', async () => {
    const c = await connect(new MockGarminProvider({ capabilities: ['steps'] }));
    const { resources } = await c.listResources();
    expect(resources.map((r) => r.uri).sort()).toEqual(['ui://garmin/steps-v2.html', 'ui://garmin/steps-v2.sdk.html']);
  });

  it('serves the same card in the Apps SDK format, telling the client not to repeat it', async () => {
    const c = await connect();
    const sdk = await c.readResource({ uri: 'ui://garmin/sleep-v2.sdk.html' });
    const apps = await c.readResource({ uri: 'ui://garmin/sleep-v2.html' });
    const content = sdk.contents[0] as { mimeType?: string; text?: string; _meta?: Record<string, unknown> };
    expect(content.mimeType).toBe(APPS_SDK_MIME_TYPE);
    expect(content.text).toBe((apps.contents[0] as { text?: string }).text);
    expect(content._meta?.['openai/widgetDescription']).toMatch(/do not repeat/i);
  });

  it('serves a self-contained HTML document', async () => {
    const c = await connect();
    const result = await c.readResource({ uri: 'ui://garmin/sleep-v2.html' });
    const content = result.contents[0] as { mimeType?: string; text?: string };
    expect(content.mimeType).toBe(APP_MIME_TYPE);
    expect(content.text).toMatch(/^<!DOCTYPE html>/);
    expect(content.text).toContain('ui/initialize');
    // No external requests, so the default restrictive CSP is enough.
    expect(content.text).not.toMatch(/\b(src|href)=["']https?:/);
    expect(content.text).not.toMatch(/\bfetch\(/);
  });

  it('embeds a script that parses for every view', () => {
    for (const view of new Set(Object.values(VIEW_FOR_TOOL))) {
      const script = inlineScript(appHtml(view));
      expect(() => new Script(script), view).not.toThrow();
      expect(script).not.toMatch(/<\/script/i);
    }
  });
});
