import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConnectionConfig } from '../../src/config/schema';
import {
  formatRedisCliOutput,
  parseCommandTokens,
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
    call: vi.fn().mockResolvedValue('OK'),
    client: vi.fn().mockResolvedValue(''),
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

  it('listDatabases parses INFO keyspace and CONFIG databases', async () => {
    const client = createClient({
      info: vi.fn().mockResolvedValue('# Keyspace\ndb0:keys=307,expires=0,avg_ttl=0\ndb2:keys=2,expires=1,avg_ttl=1000\n'),
      config: vi.fn().mockResolvedValue(['databases', '16'])
    });
    const redisClient = new RedisClient();

    const dbs = await redisClient.listDatabases({ config: createConfig() });
    expect(dbs.length).toBe(16);
    expect(dbs[0]).toEqual({ index: 0, name: 'db0', keysCount: 307 });
    expect(dbs[1]).toEqual({ index: 1, name: 'db1', keysCount: 0 });
    expect(dbs[2]).toEqual({ index: 2, name: 'db2', keysCount: 2 });
  });

  it('scanAllKeys iterates all SCAN pages until cursor is 0', async () => {
    const client = createClient({
      scan: vi
        .fn()
        .mockResolvedValueOnce(['10', ['key1', 'key2']])
        .mockResolvedValueOnce(['0', ['key3']])
    });
    const redisClient = new RedisClient();

    const allKeys = await redisClient.scanAllKeys({ config: createConfig() });
    expect(allKeys).toEqual(['key1', 'key2', 'key3']);
    expect(client.scan).toHaveBeenCalledTimes(2);
  });

  it('getSlowLogs parses SLOWLOG GET output correctly', async () => {
    const rawSlowLogs = [
      [1, 1690000000, 15400, ['GET', 'large_key'], '127.0.0.1:54321', 'test_client'],
      [2, 1690000001, 2300, ['HGETALL', 'user:100'], '127.0.0.1:54322', '']
    ];
    const client = createClient({
      call: vi.fn().mockResolvedValue(rawSlowLogs)
    });
    const redisClient = new RedisClient();

    const logs = await redisClient.getSlowLogs({ config: createConfig() }, 10);
    expect(client.call).toHaveBeenCalledWith('SLOWLOG', 'GET', '10');
    expect(logs.length).toBe(2);
    expect(logs[0]).toEqual({
      id: 1,
      timestamp: 1690000000000,
      durationUs: 15400,
      command: ['GET', 'large_key'],
      clientIp: '127.0.0.1:54321',
      clientName: 'test_client'
    });
    expect(logs[1].id).toBe(2);
  });

  it('resetSlowLogs calls SLOWLOG RESET', async () => {
    const client = createClient({
      call: vi.fn().mockResolvedValue('OK')
    });
    const redisClient = new RedisClient();

    await redisClient.resetSlowLogs({ config: createConfig() });
    expect(client.call).toHaveBeenCalledWith('SLOWLOG', 'RESET');
  });

  it('getClientList parses CLIENT LIST output into objects', async () => {
    const rawClientList = 'id=10 addr=127.0.0.1:51234 name=my-app age=3600 idle=5 flags=N db=0 cmd=client\nid=11 addr=127.0.0.1:51235 name= age=10 idle=0 flags=N db=1 cmd=set\n';
    const client = createClient({
      client: vi.fn().mockResolvedValue(rawClientList)
    });
    const redisClient = new RedisClient();

    const clients = await redisClient.getClientList({ config: createConfig() });
    expect(client.client).toHaveBeenCalledWith('LIST');
    expect(clients.length).toBe(2);
    expect(clients[0]).toEqual({
      id: '10',
      addr: '127.0.0.1:51234',
      name: 'my-app',
      age: 3600,
      idle: 5,
      flags: 'N',
      db: '0',
      cmd: 'client'
    });
    expect(clients[1].id).toBe('11');
    expect(clients[1].db).toBe('1');
  });

  it('executeRawCommand parses tokens and executes call', async () => {
    const client = createClient({
      call: vi.fn().mockResolvedValue('PONG')
    });
    const redisClient = new RedisClient();

    const res = await redisClient.executeRawCommand({ config: createConfig() }, 'PING');
    expect(client.call).toHaveBeenCalledWith('PING');
    expect(res).toBe('PONG');
  });

  it('executeRawCommand formats errors properly', async () => {
    const client = createClient({
      call: vi.fn().mockRejectedValue(new Error('ERR unknown command'))
    });
    const redisClient = new RedisClient();

    const res = await redisClient.executeRawCommand({ config: createConfig() }, 'FOOBAR');
    expect(res).toBe('(error) ERR unknown command');
  });
});

describe('truncateString', () => {
  it('leaves small strings unchanged', () => {
    expect(truncateString('hello')).toEqual({ value: 'hello', truncated: false });
  });
});

describe('parseCommandTokens & formatRedisCliOutput', () => {
  it('parses quotes and spaces properly', () => {
    expect(parseCommandTokens('SET "my key" "hello world"')).toEqual(['SET', 'my key', 'hello world']);
    expect(parseCommandTokens("HSET user:1 'field name' 123")).toEqual(['HSET', 'user:1', 'field name', '123']);
    expect(parseCommandTokens('   PING   ')).toEqual(['PING']);
  });

  it('formats various Redis return types correctly', () => {
    expect(formatRedisCliOutput(null)).toBe('(nil)');
    expect(formatRedisCliOutput(123)).toBe('(integer) 123');
    expect(formatRedisCliOutput('OK')).toBe('OK');
    expect(formatRedisCliOutput(['a', 'b'])).toBe('1) "a"\n2) "b"');
    expect(formatRedisCliOutput([])).toBe('(empty array)');
  });
});

