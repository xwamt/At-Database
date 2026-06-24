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
});
