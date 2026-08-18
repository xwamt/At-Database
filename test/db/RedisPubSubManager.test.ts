import { EventEmitter } from 'node:events';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConnectionConfig } from '../../src/config/schema';
import { RedisPubSubManager } from '../../src/db/RedisPubSubManager';

const { mockRedisInstances } = vi.hoisted(() => ({
  mockRedisInstances: [] as any[]
}));

vi.mock('ioredis', () => {
  return {
    default: class MockRedis extends EventEmitter {
      connect = vi.fn().mockResolvedValue(undefined);
      subscribe = vi.fn().mockResolvedValue(1);
      psubscribe = vi.fn().mockResolvedValue(1);
      unsubscribe = vi.fn().mockResolvedValue(1);
      punsubscribe = vi.fn().mockResolvedValue(1);
      disconnect = vi.fn();

      constructor() {
        super();
        mockRedisInstances.push(this);
      }
    }
  };
});

describe('RedisPubSubManager', () => {
  const config: ConnectionConfig = {
    id: 'r1',
    label: 'redis-local',
    driver: 'redis',
    host: '127.0.0.1',
    port: 6379,
    database: '0',
    ssl: false,
    sslAllowInvalidCert: false
  };

  beforeEach(() => {
    mockRedisInstances.length = 0;
  });

  it('starts session and delivers normal channel messages', async () => {
    const manager = new RedisPubSubManager();
    const received: any[] = [];

    await manager.startSession('session-1', { config }, (msg) => {
      received.push(msg);
    });

    const redisInstance = mockRedisInstances[0];
    expect(redisInstance).toBeDefined();

    await manager.subscribe('session-1', 'notifications');
    expect(redisInstance.subscribe).toHaveBeenCalledWith('notifications');

    redisInstance.emit('message', 'notifications', 'Hello World');

    expect(received).toHaveLength(1);
    expect(received[0].channel).toBe('notifications');
    expect(received[0].message).toBe('Hello World');

    await manager.closeSession('session-1');
    expect(redisInstance.disconnect).toHaveBeenCalled();
  });

  it('delivers pattern matching messages', async () => {
    const manager = new RedisPubSubManager();
    const received: any[] = [];

    await manager.startSession('session-2', { config }, (msg) => {
      received.push(msg);
    });

    const redisInstance = mockRedisInstances[0];
    await manager.psubscribe('session-2', 'user.*');
    expect(redisInstance.psubscribe).toHaveBeenCalledWith('user.*');

    redisInstance.emit('pmessage', 'user.*', 'user.signup', '{"userId": 123}');

    expect(received).toHaveLength(1);
    expect(received[0].pattern).toBe('user.*');
    expect(received[0].channel).toBe('user.signup');
    expect(received[0].message).toBe('{"userId": 123}');

    await manager.punsubscribe('session-2', 'user.*');
    expect(redisInstance.punsubscribe).toHaveBeenCalledWith('user.*');
  });

  it('closes all sessions cleanly on closeAll', async () => {
    const manager = new RedisPubSubManager();
    await manager.startSession('s1', { config }, () => {});
    await manager.startSession('s2', { config }, () => {});

    expect(mockRedisInstances).toHaveLength(2);

    await manager.closeAll();

    expect(mockRedisInstances[0].disconnect).toHaveBeenCalled();
    expect(mockRedisInstances[1].disconnect).toHaveBeenCalled();
  });
});
