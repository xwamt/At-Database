import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConnectionConfig } from '../../src/config/schema';
import {
  formatRedisCliOutput,
  parseCommandTokens,
  REDIS_CLI_OUTPUT_MAX_CHARS,
  REDIS_COLLECTION_PAGE_SIZE,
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
    getrangeBuffer: vi.fn(),
    strlen: vi.fn().mockResolvedValue(0),
    hgetall: vi.fn(),
    hlen: vi.fn().mockResolvedValue(0),
    hscan: vi.fn().mockResolvedValue(['0', []]),
    llen: vi.fn().mockResolvedValue(0),
    lrange: vi.fn(),
    scard: vi.fn().mockResolvedValue(0),
    smembers: vi.fn(),
    sscan: vi.fn().mockResolvedValue(['0', []]),
    zcard: vi.fn().mockResolvedValue(0),
    zrange: vi.fn(),
    xlen: vi.fn().mockResolvedValue(0),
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

  it('scanKeys uses SCAN MATCH pattern COUNT 500', async () => {
    const client = createClient({
      scan: vi.fn().mockResolvedValue(['42', ['user:1', 'user:2']])
    });
    const redisClient = new RedisClient();

    const result = await redisClient.scanKeys({ config: createConfig() }, 'user:*', '0');

    expect(client.scan).toHaveBeenCalledWith('0', 'MATCH', 'user:*', 'COUNT', 500);
    expect(result).toEqual({ cursor: '42', keys: ['user:1', 'user:2'] });
    expect(client.disconnect).toHaveBeenCalledTimes(1);
  });

  it('getKey reads string values with ttl', async () => {
    const client = createClient({
      type: vi.fn().mockResolvedValue('string'),
      ttl: vi.fn().mockResolvedValue(120),
      strlen: vi.fn().mockResolvedValue(5),
      getBuffer: vi.fn().mockResolvedValue(Buffer.from('hello'))
    });
    const redisClient = new RedisClient();

    const detail = await redisClient.getKey({ config: createConfig() }, 'greeting');

    expect(client.type).toHaveBeenCalledWith('greeting');
    expect(client.strlen).toHaveBeenCalledWith('greeting');
    expect(client.getBuffer).toHaveBeenCalledWith('greeting');
    expect(client.getrangeBuffer).not.toHaveBeenCalled();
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

  it('getKey reads hash values via HLEN + HSCAN', async () => {
    const client = createClient({
      type: vi.fn().mockResolvedValue('hash'),
      ttl: vi.fn().mockResolvedValue(-1),
      hlen: vi.fn().mockResolvedValue(2),
      hscan: vi.fn().mockResolvedValue(['0', ['id', '1', 'name', 'Ada']])
    });
    const redisClient = new RedisClient();

    const detail = await redisClient.getKey({ config: createConfig() }, 'user:1');

    expect(client.hlen).toHaveBeenCalledWith('user:1');
    expect(client.hscan).toHaveBeenCalledWith('user:1', '0', 'COUNT', REDIS_COLLECTION_PAGE_SIZE);
    expect(client.hgetall).not.toHaveBeenCalled();
    expect(detail).toEqual({
      key: 'user:1',
      type: 'hash',
      value: { id: '1', name: 'Ada' },
      ttl: -1,
      truncated: false,
      elementCount: 2
    });
  });

  it('getKey reads oversized strings with GETRANGE instead of full GET', async () => {
    const totalBytes = REDIS_VALUE_MAX_BYTES + 10;
    const client = createClient({
      type: vi.fn().mockResolvedValue('string'),
      ttl: vi.fn().mockResolvedValue(-1),
      strlen: vi.fn().mockResolvedValue(totalBytes),
      getrangeBuffer: vi.fn().mockResolvedValue(Buffer.from('x'.repeat(REDIS_VALUE_MAX_BYTES)))
    });
    const redisClient = new RedisClient();

    const detail = await redisClient.getKey({ config: createConfig() }, 'large-key');

    expect(client.getrangeBuffer).toHaveBeenCalledWith('large-key', 0, REDIS_VALUE_MAX_BYTES - 1);
    expect(client.getBuffer).not.toHaveBeenCalled();
    expect(detail.truncated).toBe(true);
    expect(detail.byteLength).toBe(totalBytes);
    expect((detail.value as string).length).toBe(REDIS_VALUE_MAX_BYTES);
  });

  it('getKey marks hashes with more than 200 fields as truncated', async () => {
    const page = Array.from({ length: 250 }, (_, index) => [`field-${index}`, `value-${index}`]).flat();
    const client = createClient({
      type: vi.fn().mockResolvedValue('hash'),
      ttl: vi.fn().mockResolvedValue(-1),
      hlen: vi.fn().mockResolvedValue(500),
      hscan: vi.fn().mockResolvedValue(['17', page])
    });
    const redisClient = new RedisClient();

    const detail = await redisClient.getKey({ config: createConfig() }, 'big-hash');

    expect(detail.truncated).toBe(true);
    expect(detail.elementCount).toBe(500);
    expect(Object.keys(detail.value as Record<string, string>)).toHaveLength(REDIS_COLLECTION_PAGE_SIZE);
    // Collection stops after the first page already contains 200 fields.
    expect(client.hscan).toHaveBeenCalledTimes(1);
  });

  it('getKey reads lists with LLEN + bounded LRANGE and marks overflow as truncated', async () => {
    const page = Array.from({ length: REDIS_COLLECTION_PAGE_SIZE }, (_, index) => `item-${index}`);
    const client = createClient({
      type: vi.fn().mockResolvedValue('list'),
      ttl: vi.fn().mockResolvedValue(-1),
      llen: vi.fn().mockResolvedValue(300),
      lrange: vi.fn().mockResolvedValue(page)
    });
    const redisClient = new RedisClient();

    const detail = await redisClient.getKey({ config: createConfig() }, 'big-list');

    expect(client.lrange).toHaveBeenCalledWith('big-list', 0, REDIS_COLLECTION_PAGE_SIZE - 1);
    expect(detail.truncated).toBe(true);
    expect(detail.elementCount).toBe(300);
    expect(detail.value as string[]).toHaveLength(REDIS_COLLECTION_PAGE_SIZE);
  });

  it('getKey reads sets with SCARD + SSCAN instead of SMEMBERS', async () => {
    const page = Array.from({ length: 250 }, (_, index) => `member-${index}`);
    const client = createClient({
      type: vi.fn().mockResolvedValue('set'),
      ttl: vi.fn().mockResolvedValue(-1),
      scard: vi.fn().mockResolvedValue(250),
      sscan: vi.fn().mockResolvedValue(['0', page])
    });
    const redisClient = new RedisClient();

    const detail = await redisClient.getKey({ config: createConfig() }, 'big-set');

    expect(client.sscan).toHaveBeenCalledWith('big-set', '0', 'COUNT', REDIS_COLLECTION_PAGE_SIZE);
    expect(client.smembers).not.toHaveBeenCalled();
    expect(detail.truncated).toBe(true);
    expect(detail.elementCount).toBe(250);
    expect(detail.value as string[]).toHaveLength(REDIS_COLLECTION_PAGE_SIZE);
  });

  it('getKey reads zsets with ZCARD + bounded ZRANGE', async () => {
    const page = Array.from({ length: REDIS_COLLECTION_PAGE_SIZE }, (_, index) => [`member-${index}`, String(index)]).flat();
    const client = createClient({
      type: vi.fn().mockResolvedValue('zset'),
      ttl: vi.fn().mockResolvedValue(-1),
      zcard: vi.fn().mockResolvedValue(250),
      zrange: vi.fn().mockResolvedValue(page)
    });
    const redisClient = new RedisClient();

    const detail = await redisClient.getKey({ config: createConfig() }, 'big-zset');

    expect(client.zrange).toHaveBeenCalledWith('big-zset', 0, REDIS_COLLECTION_PAGE_SIZE - 1, 'WITHSCORES');
    expect(detail.truncated).toBe(true);
    expect(detail.elementCount).toBe(250);
    expect(detail.value as Array<{ member: string; score: number }>).toHaveLength(REDIS_COLLECTION_PAGE_SIZE);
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

  it('executeRawCommand rejects KEYS and suggests SCAN', async () => {
    const client = createClient();
    const redisClient = new RedisClient();

    await expect(
      redisClient.executeRawCommand({ config: createConfig() }, 'KEYS *')
    ).rejects.toThrow(/SCAN/);
    expect(client.call).not.toHaveBeenCalled();
    expect(client.connect).not.toHaveBeenCalled();
  });

  it('executeRawCommand rejects destructive and blocking commands', async () => {
    const client = createClient();
    const redisClient = new RedisClient();
    const options = { config: createConfig() };

    await expect(redisClient.executeRawCommand(options, 'FLUSHALL')).rejects.toThrow(/blocked/i);
    await expect(redisClient.executeRawCommand(options, 'flushdb')).rejects.toThrow(/blocked/i);
    await expect(redisClient.executeRawCommand(options, 'MONITOR')).rejects.toThrow(/blocked/i);
    await expect(redisClient.executeRawCommand(options, 'DEBUG SLEEP 10')).rejects.toThrow(/blocked/i);
    await expect(redisClient.executeRawCommand(options, 'SHUTDOWN')).rejects.toThrow(/blocked/i);
    await expect(redisClient.executeRawCommand(options, 'CONFIG RESETSTAT')).rejects.toThrow(/blocked/i);
    expect(client.call).not.toHaveBeenCalled();
  });

  it('executeRawCommand still allows safe CONFIG subcommands', async () => {
    const client = createClient({
      call: vi.fn().mockResolvedValue(['maxmemory', '0'])
    });
    const redisClient = new RedisClient();

    const res = await redisClient.executeRawCommand({ config: createConfig() }, 'CONFIG GET maxmemory');
    expect(client.call).toHaveBeenCalledWith('CONFIG', 'GET', 'maxmemory');
    expect(res).toBe('1) "maxmemory"\n2) "0"');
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

  it('truncates CLI output above the character limit', () => {
    const huge = 'x'.repeat(REDIS_CLI_OUTPUT_MAX_CHARS + 200_000);
    const output = formatRedisCliOutput(huge);

    expect(output).toContain('output truncated');
    expect(output.length).toBeLessThan(REDIS_CLI_OUTPUT_MAX_CHARS + 200);
  });

  it('leaves CLI output below the character limit untouched', () => {
    const output = formatRedisCliOutput('small value');
    expect(output).toBe('"small value"');
  });
});

