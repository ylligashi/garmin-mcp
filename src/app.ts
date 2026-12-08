import { MemoryCache } from './cache/memory.js';
import type { AppConfig } from './config.js';
import { MockGarminProvider } from './garmin/mock.js';
import type { GarminProvider } from './garmin/provider.js';
import { HealthService } from './services/health.js';

/** Composition root shared by every transport. */
export function createProvider(config: AppConfig): GarminProvider {
  // Only the synthetic provider exists until the Personal API adapter lands.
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
