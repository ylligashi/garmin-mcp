import { describe, expect, it, vi } from 'vitest';
import { MemoryCache } from '../../src/cache/memory.js';
import { createLogger, redact } from '../../src/utils/logging.js';
import { summarize, sum } from '../../src/utils/statistics.js';

describe('MemoryCache', () => {
  it('expires entries after their TTL', () => {
    let t = 0;
    const cache = new MemoryCache({ enabled: true, maxEntries: 10, now: () => t });
    cache.set('a', 1, 1000);
    expect(cache.get('a')).toBe(1);
    t = 999;
    expect(cache.get('a')).toBe(1);
    t = 1000;
    expect(cache.get('a')).toBeUndefined();
  });

  it('evicts the least recently used entry when full', () => {
    const cache = new MemoryCache({ enabled: true, maxEntries: 2 });
    cache.set('a', 1, 10_000);
    cache.set('b', 2, 10_000);
    cache.get('a'); // a becomes most recent
    cache.set('c', 3, 10_000);
    expect(cache.get('b')).toBeUndefined();
    expect(cache.get('a')).toBe(1);
    expect(cache.get('c')).toBe(3);
    expect(cache.size).toBe(2);
  });

  it('coalesces concurrent loads and caches the result', async () => {
    const cache = new MemoryCache({ enabled: true, maxEntries: 10 });
    const loader = vi.fn(async () => 42);
    const results = await Promise.all([1, 2, 3].map(() => cache.getOrLoad('k', 1000, loader)));
    expect(results).toEqual([42, 42, 42]);
    await cache.getOrLoad('k', 1000, loader);
    expect(loader).toHaveBeenCalledTimes(1);
  });

  it('never caches failures', async () => {
    const cache = new MemoryCache({ enabled: true, maxEntries: 10 });
    const loader = vi.fn().mockRejectedValueOnce(new Error('auth')).mockResolvedValueOnce('ok');
    await expect(cache.getOrLoad('k', 1000, loader)).rejects.toThrow('auth');
    await expect(cache.getOrLoad('k', 1000, loader)).resolves.toBe('ok');
    expect(loader).toHaveBeenCalledTimes(2);
  });

  it('still coalesces but does not store when disabled', async () => {
    const cache = new MemoryCache({ enabled: false, maxEntries: 10 });
    const loader = vi.fn(async () => 1);
    await Promise.all([cache.getOrLoad('k', 1000, loader), cache.getOrLoad('k', 1000, loader)]);
    expect(loader).toHaveBeenCalledTimes(1);
    await cache.getOrLoad('k', 1000, loader);
    expect(loader).toHaveBeenCalledTimes(2);
    expect(cache.size).toBe(0);
  });

  it('rejects invalid sizes', () => {
    expect(() => new MemoryCache({ enabled: true, maxEntries: 0 })).toThrow(RangeError);
  });
});

describe('statistics', () => {
  it('excludes missing values from numerator and denominator', () => {
    expect(summarize([10, null, 20, undefined, Number.NaN])).toEqual({
      count: 2,
      missing: 3,
      mean: 15,
      min: 10,
      max: 20,
    });
  });

  it('returns nulls rather than zero when nothing is present', () => {
    expect(summarize([null, null])).toEqual({ count: 0, missing: 2, mean: null, min: null, max: null });
    expect(summarize([])).toEqual({ count: 0, missing: 0, mean: null, min: null, max: null });
    expect(sum([null])).toBeNull();
  });

  it('rounds the mean deterministically', () => {
    expect(summarize([1, 2, 2]).mean).toBe(1.7);
    expect(summarize([1, 2, 2], 3).mean).toBe(1.667);
    expect(sum([1, null, 2])).toBe(3);
  });
});

describe('logging', () => {
  it('redacts sensitive keys recursively', () => {
    expect(
      redact({
        accessToken: 'abc',
        nested: { Authorization: 'Bearer x', ok: 1 },
        list: [{ api_key: 'k' }],
        password: 'p',
      }),
    ).toEqual({
      accessToken: '[redacted]',
      nested: { Authorization: '[redacted]', ok: 1 },
      list: [{ api_key: '[redacted]' }],
      password: '[redacted]',
    });
  });

  it('writes JSON lines, honours level and never leaks secrets', () => {
    const lines: string[] = [];
    const logger = createLogger('info', (l) => lines.push(l));
    logger.debug('hidden');
    logger.info('hello', { token: 'secret-value', count: 2 });
    expect(lines).toHaveLength(1);
    const entry = JSON.parse(lines[0] ?? '{}') as Record<string, unknown>;
    expect(entry).toMatchObject({ level: 'info', message: 'hello', token: '[redacted]', count: 2 });
    expect(lines.join()).not.toContain('secret-value');
  });
});
