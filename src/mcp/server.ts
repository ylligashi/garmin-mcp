import { McpServer } from '@modelcontextprotocol/server';
import type { HealthService } from '../services/health.js';
import type { Logger } from '../utils/logging.js';
import { registerApps } from './apps.js';
import { registerTools } from './tools.js';

export const SERVER_VERSION = '0.1.0';

export interface ServerDeps {
  name: string;
  service: HealthService;
  logger: Logger;
}

const INSTRUCTIONS = [
  "Read-only access to one person's Garmin health and fitness data.",
  'Dates are local calendar dates (YYYY-MM-DD) in the time zone reported in each response.',
  'Missing values are null; never treat them as zero. Report `missingMetrics`, `partial` and `warnings` to the user.',
  'If `synthetic` is true the data is generated test data and must not be presented as real.',
  'Statistics under `statistics` and `comparison` are calculated by this server, not by Garmin. Do not give medical diagnoses.',
  'Answer with context, not only raw numbers: compare a day or night with the recent average (get_sleep_patterns, get_weekly_summary), point out notable changes, and convert seconds to hours and minutes.',
  'When a result covers several days and you can render charts or tables, show the daily values as a chart (for example sleep duration and stages per night, or steps per day) followed by a short summary.',
  'For a single headline value (fitness age, VO2 max, sleep for one night), lead with the value, then a short table of what changed and why, using the comparison and component fields.',
  'Every tool also links an interactive card (MCP Apps). When the client shows that card, it already displays the values and charts: do not repeat them as a table or chart. Keep the text to two or three sentences: a one-line headline and only the insights the card cannot show, such as trends across tools, likely causes and suggestions. Never restate the numbers on the card as a list, table or chart.',
].join(' ');

/** Builds a new MCP server instance. Cheap enough to create per request. */
export function createMcpServer({ name, service, logger }: ServerDeps): McpServer {
  const server = new McpServer({ name, version: SERVER_VERSION }, { instructions: INSTRUCTIONS });
  const tools = registerTools(server, { service, logger });
  registerApps(server, tools);
  return server;
}
