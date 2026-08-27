import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SchemaCache } from '../../src/db/schemaCache';

describe('SchemaCache', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('returns cached value within TTL without calling loader again', async () => {
    const cache = new SchemaCache();
    const loader = vi.fn().mockResolvedValue(['app', 'postgres']);

    const first = await cache.get('conn-1:databases', loader);
    vi.advanceTimersByTime(30_000);
    const second = await cache.get('conn-1:databases', loader);

    expect(first).toEqual(['app', 'postgres']);
    expect(second).toEqual(['app', 'postgres']);
    expect(loader).toHaveBeenCalledTimes(1);
  });

  it('reloads after TTL expires', async () => {
    const cache = new SchemaCache();
    const loader = vi
      .fn()
      .mockResolvedValueOnce(['app'])
      .mockResolvedValueOnce(['app', 'new_db']);

    await cache.get('conn-1:databases', loader, 60_000);
    vi.advanceTimersByTime(60_001);
    const result = await cache.get('conn-1:databases', loader, 60_000);

    expect(result).toEqual(['app', 'new_db']);
    expect(loader).toHaveBeenCalledTimes(2);
  });

  it('invalidateConnection removes all keys for the connection', async () => {
    const cache = new SchemaCache();
    const databasesLoader = vi.fn().mockResolvedValue(['app']);
    const tablesLoader = vi.fn().mockResolvedValue(['users']);

    await cache.get('conn-1:databases', databasesLoader);
    await cache.get('conn-1:app:tables', tablesLoader);
    await cache.get('conn-2:databases', vi.fn().mockResolvedValue(['other']));

    cache.invalidateConnection('conn-1');

    await cache.get('conn-1:databases', databasesLoader);
    await cache.get('conn-1:app:tables', tablesLoader);
    await cache.get('conn-2:databases', vi.fn().mockResolvedValue(['other']));

    expect(databasesLoader).toHaveBeenCalledTimes(2);
    expect(tablesLoader).toHaveBeenCalledTimes(2);
  });

  it('deduplicates concurrent gets for the same key into a single loader call', async () => {
    const cache = new SchemaCache();
    let resolveLoad: (value: string[]) => void = () => undefined;
    const loader = vi.fn(
      () =>
        new Promise<string[]>((resolve) => {
          resolveLoad = resolve;
        })
    );

    const first = cache.get('conn-1:databases', loader);
    const second = cache.get('conn-1:databases', loader);
    expect(loader).toHaveBeenCalledTimes(1);

    resolveLoad(['app']);
    await expect(first).resolves.toEqual(['app']);
    await expect(second).resolves.toEqual(['app']);
  });

  it('negative-caches loader failures and rethrows within the error TTL', async () => {
    const cache = new SchemaCache();
    const loader = vi
      .fn()
      .mockRejectedValueOnce(new Error('connect ETIMEDOUT'))
      .mockResolvedValueOnce(['app']);

    await expect(cache.get('conn-1:databases', loader)).rejects.toThrow('connect ETIMEDOUT');
    await expect(cache.get('conn-1:databases', loader)).rejects.toThrow('connect ETIMEDOUT');
    expect(loader).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(8_001);
    await expect(cache.get('conn-1:databases', loader)).resolves.toEqual(['app']);
    expect(loader).toHaveBeenCalledTimes(2);
  });

  it('honors a custom error TTL', async () => {
    const cache = new SchemaCache();
    const loader = vi
      .fn()
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce(['app']);

    await expect(cache.get('conn-1:databases', loader, 60_000, 5_000)).rejects.toThrow('boom');
    vi.advanceTimersByTime(4_999);
    await expect(cache.get('conn-1:databases', loader, 60_000, 5_000)).rejects.toThrow('boom');
    expect(loader).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(2);
    await expect(cache.get('conn-1:databases', loader, 60_000, 5_000)).resolves.toEqual(['app']);
    expect(loader).toHaveBeenCalledTimes(2);
  });

  it('invalidateConnection drops negative-cached errors so a manual refresh retries immediately', async () => {
    const cache = new SchemaCache();
    const loader = vi
      .fn()
      .mockRejectedValueOnce(new Error('tunnel down'))
      .mockResolvedValueOnce(['app']);

    await expect(cache.get('conn-1:databases', loader)).rejects.toThrow('tunnel down');
    cache.invalidateConnection('conn-1');

    await expect(cache.get('conn-1:databases', loader)).resolves.toEqual(['app']);
    expect(loader).toHaveBeenCalledTimes(2);
  });

  it('clear removes every entry', async () => {
    const cache = new SchemaCache();
    const loader = vi.fn().mockResolvedValue(['app']);

    await cache.get('conn-1:databases', loader);
    await cache.get('conn-2:databases', loader);
    cache.clear();
    await cache.get('conn-1:databases', loader);
    await cache.get('conn-2:databases', loader);

    expect(loader).toHaveBeenCalledTimes(4);
  });

  it('evicts the oldest entry once the cache exceeds 200 entries', async () => {
    const cache = new SchemaCache();
    const firstLoader = vi.fn().mockResolvedValue('first');

    await cache.get('conn-0:databases', firstLoader);
    for (let i = 1; i <= 200; i++) {
      await cache.get(`conn-${i}:databases`, vi.fn().mockResolvedValue(i));
    }

    await cache.get('conn-0:databases', firstLoader);
    expect(firstLoader).toHaveBeenCalledTimes(2);

    const recentLoader = vi.fn().mockResolvedValue('unused');
    await expect(cache.get('conn-200:databases', recentLoader)).resolves.toBe(200);
    expect(recentLoader).not.toHaveBeenCalled();
  });
});
