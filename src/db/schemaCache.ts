interface CacheEntry {
  promise: Promise<unknown>;
  /** In-flight entries stay at Infinity; the settle handlers assign the real deadline. */
  expiresAt: number;
}

/** Simple FIFO bound so a long session cannot grow the cache without limit. */
const MAX_ENTRIES = 200;

/**
 * Failed loads are kept briefly so an expanded-but-broken tree node does not
 * hammer the target with a TCP/SSH attempt on every re-render.
 */
const ERROR_TTL_MS = 8_000;

export class SchemaCache {
  private readonly entries = new Map<string, CacheEntry>();

  /**
   * Caches the loader's promise rather than its value: concurrent callers of
   * the same key share one in-flight load, and rejections are negative-cached
   * for `errorTtlMs` (re-awaiting the stored promise re-throws the original
   * error without invoking the loader again).
   */
  get<T>(key: string, loader: () => Promise<T>, ttlMs = 60_000, errorTtlMs = ERROR_TTL_MS): Promise<T> {
    const now = Date.now();
    const hit = this.entries.get(key);
    if (hit && hit.expiresAt > now) {
      return hit.promise as Promise<T>;
    }

    const entry: CacheEntry = {
      promise: loader(),
      expiresAt: Number.POSITIVE_INFINITY
    };
    this.entries.set(key, entry);
    this.evictOldest();

    entry.promise.then(
      () => {
        entry.expiresAt = Date.now() + ttlMs;
      },
      () => {
        entry.expiresAt = Date.now() + errorTtlMs;
      }
    );

    return entry.promise as Promise<T>;
  }

  invalidateConnection(connectionId: string): void {
    const prefix = `${connectionId}:`;
    for (const key of this.entries.keys()) {
      if (key.startsWith(prefix)) {
        this.entries.delete(key);
      }
    }
  }

  clear(): void {
    this.entries.clear();
  }

  private evictOldest(): void {
    while (this.entries.size > MAX_ENTRIES) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey === undefined) {
        return;
      }
      this.entries.delete(oldestKey);
    }
  }
}
