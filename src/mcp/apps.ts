import type { McpServer } from '@modelcontextprotocol/server';
import { WIDGET_CSS } from './ui/styles.js';
import { garminWidget } from './ui/widget.js';

/** MIME type for MCP Apps HTML resources (io.modelcontextprotocol/ui). */
export const APP_MIME_TYPE = 'text/html;profile=mcp-app';

/**
 * Bump when a card changes in a way that cached copies would render wrongly. Hosts treat the resource URI
 * as a cache key.
 */
const UI_VERSION = 'v2';

/** Which card each tool renders into. */
export const VIEW_FOR_TOOL: Readonly<Record<string, string>> = {
  get_daily_summary: 'daily',
  get_sleep: 'sleep',
  get_sleep_patterns: 'sleep-patterns',
  get_weekly_summary: 'weekly',
  get_body_battery: 'body-battery',
  get_heart_rate: 'heart-rate',
  get_hrv: 'hrv',
  get_stress: 'stress',
  get_steps: 'steps',
  get_weight: 'weight',
  get_fitness_age: 'fitness-age',
  get_vo2_max: 'vo2',
  get_heart_rate_zones: 'hr-zones',
  get_spo2: 'spo2',
  get_hydration: 'hydration',
  get_nutrition: 'nutrition',
  get_menstrual_cycle: 'cycle',
  get_wellness_activities: 'wellness',
  get_weight_goal: 'weight-goal',
  get_user_settings: 'settings',
  get_activities: 'activities',
  get_activity_details: 'activity-details',
};

/**
 * MIME type of the Apps SDK card format. Some clients (for example mobile apps) render only this format, not
 * MCP Apps, so every card is also served under a second URI with this type. The HTML is the same: the widget
 * reads its data from either bridge.
 */
export const APPS_SDK_MIME_TYPE = 'text/html+skybridge';

export function uiResourceUri(view: string): string {
  return `ui://garmin/${view}-${UI_VERSION}.html`;
}

export function appsSdkResourceUri(view: string): string {
  return `ui://garmin/${view}-${UI_VERSION}.sdk.html`;
}

/** Tells the client what the card already shows, so its text answer does not repeat it. */
function widgetDescription(view: string): string {
  return `The user already sees a Garmin ${view.replace(/-/g, ' ')} card with the headline value, tiles, chart and data table. Do not repeat those numbers, tables or charts. Reply with one short headline and only insights the card cannot show.`;
}

/** Tool `_meta` that links a tool to its card in both formats, or undefined when the tool has none. */
export function uiMetaForTool(tool: string): Record<string, unknown> | undefined {
  const view = VIEW_FOR_TOOL[tool];
  if (view === undefined) return undefined;
  return {
    ui: { resourceUri: uiResourceUri(view) },
    'openai/outputTemplate': appsSdkResourceUri(view),
    'openai/toolInvocation/invoking': 'Reading your Garmin data',
    'openai/toolInvocation/invoked': 'Garmin data loaded',
  };
}

// `</` must not appear inside an inline script; the widget source never needs it literally.
const safeScript = (source: string): string => source.replace(/<\/(script)/gi, '<\\/$1');

/** A self-contained HTML document for one card. No external requests, so the default CSP applies. */
export function appHtml(view: string): string {
  const script = safeScript(`(${garminWidget.toString()})(${JSON.stringify(view)});`);
  return [
    '<!DOCTYPE html>',
    '<html lang="en">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<meta name="color-scheme" content="light dark">',
    `<style>${WIDGET_CSS}</style>`,
    '</head>',
    '<body>',
    '<div id="app"></div>',
    `<script>${script}</script>`,
    '</body>',
    '</html>',
  ].join('\n');
}

/** Registers one UI resource per card. Hosts without MCP Apps support simply never read them. */
export function registerApps(server: McpServer, tools: readonly string[]): void {
  const views = new Set(tools.map((t) => VIEW_FOR_TOOL[t]).filter((v): v is string => v !== undefined));
  for (const view of views) {
    const uri = uiResourceUri(view);
    let html: string | undefined;
    server.registerResource(
      `card-${view}`,
      uri,
      {
        title: `Garmin ${view.replace(/-/g, ' ')} card`,
        description: `Interactive card for the ${view.replace(/-/g, ' ')} tool result.`,
        mimeType: APP_MIME_TYPE,
        _meta: { ui: { prefersBorder: true } },
      },
      () => {
        html ??= appHtml(view);
        return { contents: [{ uri, mimeType: APP_MIME_TYPE, text: html, _meta: { ui: { prefersBorder: true } } }] };
      },
    );

    const sdkUri = appsSdkResourceUri(view);
    const sdkMeta = {
      'openai/widgetPrefersBorder': true,
      'openai/widgetDescription': widgetDescription(view),
      // The card makes no network requests and loads nothing external.
      'openai/widgetCSP': { connect_domains: [], resource_domains: [] },
    };
    server.registerResource(
      `card-${view}-sdk`,
      sdkUri,
      {
        title: `Garmin ${view.replace(/-/g, ' ')} card (Apps SDK)`,
        description: `Interactive card for the ${view.replace(/-/g, ' ')} tool result, in the Apps SDK format.`,
        mimeType: APPS_SDK_MIME_TYPE,
        _meta: sdkMeta,
      },
      () => {
        html ??= appHtml(view);
        return { contents: [{ uri: sdkUri, mimeType: APPS_SDK_MIME_TYPE, text: html, _meta: sdkMeta }] };
      },
    );
  }
}
