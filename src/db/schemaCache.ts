interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

export class SchemaCache {
  private readonly entries = new Map<string, CacheEntry<unknown>>();

  async get<T>(key: string, loader: () => Promise<T>, ttlMs = 60_000): Promise<T> {
    const now = Date.now();
    const hit = this.entries.get(key);
    if (hit && hit.expiresAt > now) {
      return hit.value as T;
    }
    const value = await loader();
    this.entries.set(key, { value, expiresAt: now + ttlMs });
    return value;
  }

  invalidateConnection(connectionId: string): void {
    const prefix = `${connectionId}:`;
    for (const key of this.entries.keys()) {
      if (key.startsWith(prefix)) {
        this.entries.delete(key);
      }
    }
  }
}
