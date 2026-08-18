import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConnectionConfig } from '../../src/config/schema';
import {
  REDIS_VALUE_MAX_BYTES,
  RedisClient,
  truncateString
} from '../../src/db/RedisClient';

const { RedisMock } = vi.hoisted(() => ({
  RedisMock: vi.fn()
}));

vi.mock('ioredis', () => ({
  default: RedisMock
}));

function createConfig(): ConnectionConfig {
  return {
    id: 'redis-1',
    label: 'redis',
    driver: 'redis',
    host: '127.0.0.1',
    port: 6379,
    database: '0',
    ssl: false,
    sslAllowInvalidCert: false
  };
}

function createClient(overrides: Record<string, unknown> = {}) {
  const client = {
    connect: vi.fn().mockResolvedValue(undefined),
    disconnect: vi.fn(),
    ping: vi.fn().mockResolvedValue('PONG'),
    scan: vi.fn(),
    type: vi.fn(),
    ttl: vi.fn(),
    get: vi.fn(),
    getBuffer: vi.fn(),
    hgetall: vi.fn(),
    lrange: vi.fn(),
    smembers: vi.fn(),
    zrange: vi.fn(),
    xrange: vi.fn(),
    set: vi.fn().mockResolvedValue('OK'),
    hset: vi.fn().mockResolvedValue(1),
    expire: vi.fn().mockResolvedValue(1),
    del: vi.fn().mockResolvedValue(1),
    ...overrides
  };
  RedisMock.mockImplementation(() => client);
  return client;
}

describe('RedisClient', () => {
  beforeEach(() => {
    RedisMock.mockReset();
  });

  it('testConnection pings redis', async () => {
    const client = createClient();
    const redisClient = new RedisClient();

    await redisClient.testConnection({ config: createConfig() });

    expect(client.connect).toHaveBeenCalledTimes(1);
    expect(client.ping).toHaveBeenCalledTimes(1);
    expect(client.disconnect).toHaveBeenCalledTimes(1);
  });

  it('scanKeys uses SCAN MATCH pattern COUNT 100', async () => {
    const client = createClient({
      scan: vi.fn().mockResolvedValue(['42', ['user:1', 'user:2']])
    });
    const redisClient = new RedisClient();

    const result = await redisClient.scanKeys({ config: createConfig() }, 'user:*', '0');

    expect(client.scan).toHaveBeenCalledWith('0', 'MATCH', 'user:*', 'COUNT', 100);
    expect(result).toEqual({ cursor: '42', keys: ['user:1', 'user:2'] });
    expect(client.disconnect).toHaveBeenCalledTimes(1);
  });

  it('getKey reads string values with ttl', async () => {
    const client = createClient({
      type: vi.fn().mockResolvedValue('string'),
      ttl: vi.fn().mockResolvedValue(120),
      getBuffer: vi.fn().mockResolvedValue(Buffer.from('hello'))
    });
    const redisClient = new RedisClient();

    const detail = await redisClient.getKey({ config: createConfig() }, 'greeting');

    expect(client.type).toHaveBeenCalledWith('greeting');
    expect(client.getBuffer).toHaveBeenCalledWith('greeting');
    expect(detail).toEqual({
      key: 'greeting',
      type: 'string',
      value: 'hello',
      ttl: 120,
      truncated: false,
      display: 'text',
      byteLength: 5
    });
  });

  it('getKey reads hash values', async () => {
    const client = createClient({
      type: vi.fn().mockResolvedValue('hash'),
      ttl: vi.fn().mockResolvedValue(-1),
      hgetall: vi.fn().mockResolvedValue({ id: '1', name: 'Ada' })
    });
    const redisClient = new RedisClient();

    const detail = await redisClient.getKey({ config: createConfig() }, 'user:1');

    expect(client.hgetall).toHaveBeenCalledWith('user:1');
    expect(detail).toEqual({
      key: 'user:1',
      type: 'hash',
      value: { id: '1', name: 'Ada' },
      ttl: -1,
      truncated: false
    });
  });

  it('getKey truncates values larger than 256KB', async () => {
    const large = 'x'.repeat(REDIS_VALUE_MAX_BYTES + 10);
    const client = createClient({
      type: vi.fn().mockResolvedValue('string'),
      ttl: vi.fn().mockResolvedValue(-1),
      getBuffer: vi.fn().mockResolvedValue(Buffer.from(large))
    });
    const redisClient = new RedisClient();

    const detail = await redisClient.getKey({ config: createConfig() }, 'large-key');

    expect(detail.truncated).toBe(true);
    expect(detail.byteLength).toBe(Buffer.byteLength(large, 'utf8'));
    expect((detail.value as string).length).toBeLessThan(large.length);
  });

  it('setKey writes string and hash values', async () => {
    const client = createClient();
    const redisClient = new RedisClient();
    const options = { config: createConfig() };

    await redisClient.setKey(options, 'greeting', 'hello', 'string');
    await redisClient.setKey(options, 'user:1', { id: '1', name: 'Ada' }, 'hash');

    expect(client.set).toHaveBeenCalledWith('greeting', 'hello');
    expect(client.hset).toHaveBeenCalledWith('user:1', { id: '1', name: 'Ada' });
  });

  it('setTtl and deleteKey call expire and del', async () => {
    const client = createClient();
    const redisClient = new RedisClient();
    const options = { config: createConfig() };

    await redisClient.setTtl(options, 'greeting', 60);
    await redisClient.deleteKey(options, 'greeting');

    expect(client.expire).toHaveBeenCalledWith('greeting', 60);
    expect(client.del).toHaveBeenCalledWith('greeting');
  });

  it('reuses pooled redis client without disconnecting', async () => {
    const client = createClient({
      scan: vi.fn().mockResolvedValue(['0', ['key-a']])
    });
    const redisClient = new RedisClient();
    const options = {
      config: createConfig(),
      redis: client as unknown as import('ioredis').default,
      pooledDatabase: '0'
    };

    await redisClient.scanKeys(options, '*');

    expect(RedisMock).not.toHaveBeenCalled();
    expect(client.scan).toHaveBeenCalledTimes(1);
    expect(client.disconnect).not.toHaveBeenCalled();
  });
});

describe('truncateString', () => {
  it('leaves small strings unchanged', () => {
    expect(truncateString('hello')).toEqual({ value: 'hello', truncated: false });
  });
});
