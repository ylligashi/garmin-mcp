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

export function uiResourceUri(view: string): string {
  return `ui://garmin/${view}-${UI_VERSION}.html`;
}

/** Tool `_meta` that links a tool to its card, or undefined when the tool has none. */
export function uiMetaForTool(tool: string): { ui: { resourceUri: string } } | undefined {
  const view = VIEW_FOR_TOOL[tool];
  return view === undefined ? undefined : { ui: { resourceUri: uiResourceUri(view) } };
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
  }
}
