import { MemoryCache } from './cache/memory.js';
import type { AppConfig } from './config.js';
import { MockGarminProvider } from './garmin/mock.js';
import { PersonalApiProvider } from './garmin/personal-api.js';
import type { GarminProvider } from './garmin/provider.js';
import { HealthService } from './services/health.js';
import type { Logger } from './utils/logging.js';

/** Composition root shared by every transport. */
export function createProvider(config: AppConfig, logger?: Logger): GarminProvider {
  if (config.provider === 'garmin' && config.garmin) {
    return new PersonalApiProvider({ apiKey: config.garmin.apiKey, region: config.garmin.region, logger });
  }
  return new MockGarminProvider({ timeZone: config.timeZone });
}

export function createHealthService(
  config: AppConfig,
  provider: GarminProvider = createProvider(config),
): HealthService {
  const cache = new MemoryCache({ enabled: config.cache.enabled, maxEntries: config.cache.maxEntries });
  return new HealthService({
    provider,
    cache,
    timeZone: config.timeZone,
    maxRangeDays: config.maxRangeDays,
    ttlOverrideSeconds: config.cache.ttlOverrideSeconds,
  });
}
