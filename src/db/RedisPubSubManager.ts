import Redis from 'ioredis';
import type { RedisConnectOptions } from './RedisClient';
import type { RedisPubSubMessage } from './redisTypes';

interface SubscriberSession {
  client: Redis;
  channels: Set<string>;
  patterns: Set<string>;
  onMessage: (message: RedisPubSubMessage) => void;
}

export class RedisPubSubManager {
  private sessions = new Map<string, SubscriberSession>();

  async startSession(
    sessionId: string,
    options: RedisConnectOptions,
    onMessage: (message: RedisPubSubMessage) => void
  ): Promise<void> {
    await this.closeSession(sessionId);

    const { config, password, timeoutMs = 10_000 } = options;
    const client = new Redis({
      host: config.host,
      port: config.port,
      password: password || undefined,
      username: config.username || undefined,
      db: Number(config.database ?? 0),
      connectTimeout: timeoutMs,
      maxRetriesPerRequest: 0,
      lazyConnect: true,
      ...(config.ssl ? { tls: {} } : {})
    });

    client.on('message', (channel: string, message: string) => {
      onMessage({
        channel,
        message,
        timestamp: Date.now()
      });
    });

    client.on('pmessage', (pattern: string, channel: string, message: string) => {
      onMessage({
        channel,
        pattern,
        message,
        timestamp: Date.now()
      });
    });

    await client.connect();

    this.sessions.set(sessionId, {
      client,
      channels: new Set(),
      patterns: new Set(),
      onMessage
    });
  }

  async subscribe(sessionId: string, channel: string): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (!session) {
      throw new Error(`PubSub session not found: ${sessionId}`);
    }
    if (session.channels.has(channel)) {
      return;
    }
    await session.client.subscribe(channel);
    session.channels.add(channel);
  }

  async psubscribe(sessionId: string, pattern: string): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (!session) {
      throw new Error(`PubSub session not found: ${sessionId}`);
    }
    if (session.patterns.has(pattern)) {
      return;
    }
    await session.client.psubscribe(pattern);
    session.patterns.add(pattern);
  }

  async unsubscribe(sessionId: string, channel: string): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (!session) {
      return;
    }
    if (session.channels.has(channel)) {
      await session.client.unsubscribe(channel);
      session.channels.delete(channel);
    }
  }

  async punsubscribe(sessionId: string, pattern: string): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (!session) {
      return;
    }
    if (session.patterns.has(pattern)) {
      await session.client.punsubscribe(pattern);
      session.patterns.delete(pattern);
    }
  }

  getSubscriptions(sessionId: string): { channels: string[]; patterns: string[] } {
    const session = this.sessions.get(sessionId);
    if (!session) {
      return { channels: [], patterns: [] };
    }
    return {
      channels: Array.from(session.channels),
      patterns: Array.from(session.patterns)
    };
  }

  async closeSession(sessionId: string): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (!session) {
      return;
    }
    this.sessions.delete(sessionId);
    session.client.disconnect();
  }

  async closeAll(): Promise<void> {
    const sessions = Array.from(this.sessions.values());
    this.sessions.clear();
    for (const session of sessions) {
      session.client.disconnect();
    }
  }
}
