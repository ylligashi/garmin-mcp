export interface CacheOptions {
  maxEntries: number;
  enabled: boolean;
  now?: () => number;
}

interface Entry<V> {
  value: V;
  expiresAt: number;
}

/**
 * Bounded in-memory TTL + LRU cache with request coalescing. Nothing is
 * persisted; contents vanish on restart. Failed loads are never cached.
 * Coalescing of concurrent identical loads applies even when caching is
 * disabled.
 */
export class MemoryCache {
  private readonly entries = new Map<string, Entry<unknown>>();
  private readonly inflight = new Map<string, Promise<unknown>>();
  private readonly maxEntries: number;
  private readonly enabled: boolean;
  private readonly now: () => number;

  constructor(options: CacheOptions) {
    if (!Number.isInteger(options.maxEntries) || options.maxEntries < 1) {
      throw new RangeError('maxEntries must be a positive integer');
    }
    this.maxEntries = options.maxEntries;
    this.enabled = options.enabled;
    this.now = options.now ?? Date.now;
  }

  get size(): number {
    return this.entries.size;
  }

  // Heterogeneous cache: callers own the key-to-type mapping.
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters
  get<V>(key: string): V | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt <= this.now()) {
      this.entries.delete(key);
      return undefined;
    }
    // Refresh recency.
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry.value as V;
  }

  set(key: string, value: unknown, ttlMs: number): void {
    if (!this.enabled || ttlMs <= 0) return;
    this.entries.delete(key);
    this.entries.set(key, { value, expiresAt: this.now() + ttlMs });
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }

  async getOrLoad<V>(key: string, ttlMs: number, loader: () => Promise<V>): Promise<V> {
    const cached = this.get<V>(key);
    if (cached !== undefined) return cached;
    const pending = this.inflight.get(key);
    if (pending) return pending as Promise<V>;
    const promise = (async () => {
      try {
        const value = await loader();
        this.set(key, value, ttlMs);
        return value;
      } finally {
        this.inflight.delete(key);
      }
    })();
    this.inflight.set(key, promise);
    return promise;
  }

  clear(): void {
    this.entries.clear();
  }
}
