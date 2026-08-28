import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConnectionConfig } from '../../src/config/schema';
import {
  formatRedisCliOutput,
  parseCommandTokens,
  REDIS_CLI_OUTPUT_MAX_CHARS,
  REDIS_COLLECTION_PAGE_SIZE,
  REDIS_STREAM_PAGE_SIZE,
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

/** Chainable MULTI mock that records queued commands in order. */
function createMultiMock(): {
  commands: Array<{ cmd: string; args: unknown[] }>;
  exec: ReturnType<typeof vi.fn>;
} & Record<string, unknown> {
  const commands: Array<{ cmd: string; args: unknown[] }> = [];
  const multi: Record<string, unknown> & {
    commands: Array<{ cmd: string; args: unknown[] }>;
    exec: ReturnType<typeof vi.fn>;
  } = {
    commands,
    exec: vi.fn().mockResolvedValue([])
  };
  for (const cmd of ['hset', 'hdel', 'lset', 'lrem']) {
    multi[cmd] = vi.fn((...args: unknown[]) => {
      commands.push({ cmd, args });
      return multi;
    });
  }
  return multi;
}

function createClient(overrides: Record<string, unknown> = {}) {
  const multi = createMultiMock();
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
    xadd: vi.fn().mockResolvedValue('1-0'),
    xdel: vi.fn().mockResolvedValue(1),
    set: vi.fn().mockResolvedValue('OK'),
    hset: vi.fn().mockResolvedValue(1),
    expire: vi.fn().mockResolvedValue(1),
    persist: vi.fn().mockResolvedValue(1),
    del: vi.fn().mockResolvedValue(1),
    exists: vi.fn().mockResolvedValue(0),
    lpush: vi.fn().mockResolvedValue(1),
    rpush: vi.fn().mockResolvedValue(1),
    lset: vi.fn().mockResolvedValue('OK'),
    sadd: vi.fn().mockResolvedValue(1),
    srem: vi.fn().mockResolvedValue(1),
    zadd: vi.fn().mockResolvedValue(1),
    zrem: vi.fn().mockResolvedValue(1),
    multi: vi.fn(() => multi),
    call: vi.fn().mockResolvedValue('OK'),
    client: vi.fn().mockResolvedValue(''),
    __multi: multi,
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
      byteLength: 5,
      nextCursor: null
    });
  });

  it('getKey ignores pagination for string keys', async () => {
    const client = createClient({
      type: vi.fn().mockResolvedValue('string'),
      ttl: vi.fn().mockResolvedValue(-1),
      strlen: vi.fn().mockResolvedValue(5),
      getBuffer: vi.fn().mockResolvedValue(Buffer.from('hello'))
    });
    const redisClient = new RedisClient();

    const detail = await redisClient.getKey({ config: createConfig() }, 'greeting', {
      cursor: '100',
      count: 10
    });

    expect(client.getBuffer).toHaveBeenCalledWith('greeting');
    expect(detail.value).toBe('hello');
    expect(detail.truncated).toBe(false);
    expect(detail.nextCursor).toBeNull();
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
      elementCount: 2,
      nextCursor: null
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

  it('getKey reports remaining hash fields via nextCursor, not truncated', async () => {
    const page = Array.from({ length: 250 }, (_, index) => [`field-${index}`, `value-${index}`]).flat();
    const client = createClient({
      type: vi.fn().mockResolvedValue('hash'),
      ttl: vi.fn().mockResolvedValue(-1),
      hlen: vi.fn().mockResolvedValue(500),
      hscan: vi.fn().mockResolvedValue(['17', page])
    });
    const redisClient = new RedisClient();

    const detail = await redisClient.getKey({ config: createConfig() }, 'big-hash');

    // truncated is reserved for single values above the 256KB cap.
    expect(detail.truncated).toBe(false);
    expect(detail.elementCount).toBe(500);
    expect(detail.nextCursor).toBe('17');
    // Full batches are kept (SCAN cursors cannot resume mid-batch), so this
    // page holds all 250 scanned fields even though the target was 200.
    expect(Object.keys(detail.value as Record<string, string>)).toHaveLength(250);
    expect(client.hscan).toHaveBeenCalledTimes(1);
  });

  it('getKey chains HSCAN cursors across pages and ends with nextCursor null', async () => {
    const client = createClient({
      type: vi.fn().mockResolvedValue('hash'),
      ttl: vi.fn().mockResolvedValue(-1),
      hlen: vi.fn().mockResolvedValue(4),
      hscan: vi.fn().mockResolvedValueOnce(['0', ['c', '3', 'd', '4']])
    });
    const redisClient = new RedisClient();

    // Second page: resume from cursor '9' handed out by the first page.
    const detail = await redisClient.getKey({ config: createConfig() }, 'h', { cursor: '9' });

    expect(client.hscan).toHaveBeenCalledWith('h', '9', 'COUNT', REDIS_COLLECTION_PAGE_SIZE);
    expect(detail.value).toEqual({ c: '3', d: '4' });
    expect(detail.nextCursor).toBeNull();
  });

  it('getKey reads lists with LLEN + offset-based LRANGE pages', async () => {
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
    expect(detail.truncated).toBe(false);
    expect(detail.elementCount).toBe(300);
    expect(detail.value as string[]).toHaveLength(REDIS_COLLECTION_PAGE_SIZE);
    expect(detail.nextCursor).toBe(String(REDIS_COLLECTION_PAGE_SIZE));
  });

  it('getKey list pagination: non-exact final page ends with nextCursor null', async () => {
    const lastPage = Array.from({ length: 100 }, (_, index) => `item-${200 + index}`);
    const client = createClient({
      type: vi.fn().mockResolvedValue('list'),
      ttl: vi.fn().mockResolvedValue(-1),
      llen: vi.fn().mockResolvedValue(300),
      lrange: vi.fn().mockResolvedValue(lastPage)
    });
    const redisClient = new RedisClient();

    const detail = await redisClient.getKey({ config: createConfig() }, 'big-list', { cursor: '200' });

    expect(client.lrange).toHaveBeenCalledWith('big-list', 200, 200 + REDIS_COLLECTION_PAGE_SIZE - 1);
    expect(detail.value as string[]).toHaveLength(100);
    expect(detail.nextCursor).toBeNull();
  });

  it('getKey list pagination: exact division still terminates with nextCursor null', async () => {
    const lastPage = Array.from({ length: REDIS_COLLECTION_PAGE_SIZE }, (_, index) => `item-${index}`);
    const client = createClient({
      type: vi.fn().mockResolvedValue('list'),
      ttl: vi.fn().mockResolvedValue(-1),
      llen: vi.fn().mockResolvedValue(400),
      lrange: vi.fn().mockResolvedValue(lastPage)
    });
    const redisClient = new RedisClient();

    const detail = await redisClient.getKey({ config: createConfig() }, 'big-list', { cursor: '200' });

    // 200 + 200 = 400 = LLEN → everything loaded.
    expect(detail.nextCursor).toBeNull();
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
    expect(detail.truncated).toBe(false);
    expect(detail.elementCount).toBe(250);
    expect(detail.value as string[]).toHaveLength(250);
    expect(detail.nextCursor).toBeNull();
  });

  it('getKey reads zsets with ZCARD + offset-based ZRANGE pages', async () => {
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
    expect(detail.truncated).toBe(false);
    expect(detail.elementCount).toBe(250);
    expect(detail.value as Array<{ member: string; score: number }>).toHaveLength(REDIS_COLLECTION_PAGE_SIZE);
    expect(detail.nextCursor).toBe(String(REDIS_COLLECTION_PAGE_SIZE));
  });

  it('getKey zset pagination resumes from the offset cursor', async () => {
    const page = ['member-200', '200', 'member-201', '201'];
    const client = createClient({
      type: vi.fn().mockResolvedValue('zset'),
      ttl: vi.fn().mockResolvedValue(-1),
      zcard: vi.fn().mockResolvedValue(202),
      zrange: vi.fn().mockResolvedValue(page)
    });
    const redisClient = new RedisClient();

    const detail = await redisClient.getKey({ config: createConfig() }, 'big-zset', { cursor: '200' });

    expect(client.zrange).toHaveBeenCalledWith('big-zset', 200, 200 + REDIS_COLLECTION_PAGE_SIZE - 1, 'WITHSCORES');
    expect(detail.value).toEqual([
      { member: 'member-200', score: 200 },
      { member: 'member-201', score: 201 }
    ]);
    expect(detail.nextCursor).toBeNull();
  });

  it('getKey stream first page starts at -, full page hands out the last id as cursor', async () => {
    const page = Array.from({ length: REDIS_STREAM_PAGE_SIZE }, (_, index) => [
      `${index + 1}-0`,
      ['field', `v${index}`]
    ]) as Array<[string, string[]]>;
    const client = createClient({
      type: vi.fn().mockResolvedValue('stream'),
      ttl: vi.fn().mockResolvedValue(-1),
      xlen: vi.fn().mockResolvedValue(500),
      xrange: vi.fn().mockResolvedValue(page)
    });
    const redisClient = new RedisClient();

    const detail = await redisClient.getKey({ config: createConfig() }, 'events');

    expect(client.xrange).toHaveBeenCalledWith('events', '-', '+', 'COUNT', REDIS_STREAM_PAGE_SIZE);
    expect(detail.truncated).toBe(false);
    expect(detail.elementCount).toBe(500);
    expect(detail.nextCursor).toBe(`${REDIS_STREAM_PAGE_SIZE}-0`);
  });

  it('getKey stream continuation uses an exclusive start and stops on partial pages', async () => {
    const page = [['101-0', ['field', 'v']]] as Array<[string, string[]]>;
    const client = createClient({
      type: vi.fn().mockResolvedValue('stream'),
      ttl: vi.fn().mockResolvedValue(-1),
      xlen: vi.fn().mockResolvedValue(101),
      xrange: vi.fn().mockResolvedValue(page)
    });
    const redisClient = new RedisClient();

    const detail = await redisClient.getKey({ config: createConfig() }, 'events', { cursor: '100-0' });

    expect(client.xrange).toHaveBeenCalledWith('events', '(100-0', '+', 'COUNT', REDIS_STREAM_PAGE_SIZE);
    expect(detail.value).toEqual([{ id: '101-0', fields: { field: 'v' } }]);
    expect(detail.nextCursor).toBeNull();
  });

  it('setKey writes strings with KEEPTTL and hashes through MULTI', async () => {
    const client = createClient();
    const redisClient = new RedisClient();
    const options = { config: createConfig() };

    await redisClient.setKey(options, 'greeting', 'hello', 'string');
    await redisClient.setKey(options, 'user:1', { id: '1', name: 'Ada' }, 'hash');

    expect(client.set).toHaveBeenCalledWith('greeting', 'hello', 'KEEPTTL');
    expect(client.__multi.commands).toEqual([
      { cmd: 'hset', args: ['user:1', { id: '1', name: 'Ada' }] }
    ]);
    expect(client.__multi.exec).toHaveBeenCalledTimes(1);
  });

  it('setKey falls back to TTL read + SET + EXPIRE when KEEPTTL is unsupported', async () => {
    const set = vi
      .fn()
      .mockRejectedValueOnce(new Error('ERR syntax error'))
      .mockResolvedValueOnce('OK');
    const client = createClient({
      set,
      ttl: vi.fn().mockResolvedValue(90)
    });
    const redisClient = new RedisClient();

    await redisClient.setKey({ config: createConfig() }, 'greeting', 'hello', 'string');

    expect(set).toHaveBeenNthCalledWith(1, 'greeting', 'hello', 'KEEPTTL');
    expect(client.ttl).toHaveBeenCalledWith('greeting');
    expect(set).toHaveBeenNthCalledWith(2, 'greeting', 'hello');
    expect(client.expire).toHaveBeenCalledWith('greeting', 90);
  });

  it('setKey hash queues HSET and HDEL together for diff saves', async () => {
    const client = createClient();
    const redisClient = new RedisClient();

    await redisClient.setKey({ config: createConfig() }, 'user:1', { a: '1' }, 'hash', ['b', 'c']);

    expect(client.__multi.commands).toEqual([
      { cmd: 'hset', args: ['user:1', { a: '1' }] },
      { cmd: 'hdel', args: ['user:1', 'b', 'c'] }
    ]);
  });

  it('setKey hash delete-only saves still issue HDEL', async () => {
    const client = createClient();
    const redisClient = new RedisClient();

    await redisClient.setKey({ config: createConfig() }, 'user:1', {}, 'hash', ['b']);

    expect(client.__multi.commands).toEqual([{ cmd: 'hdel', args: ['user:1', 'b'] }]);
  });

  it('setKey hash with no changes and no deletions is a no-op', async () => {
    const client = createClient();
    const redisClient = new RedisClient();

    await redisClient.setKey({ config: createConfig() }, 'user:1', {}, 'hash');

    expect(client.multi).not.toHaveBeenCalled();
  });

  it('setTtl, persist and deleteKey call expire, persist and del', async () => {
    const client = createClient();
    const redisClient = new RedisClient();
    const options = { config: createConfig() };

    await redisClient.setTtl(options, 'greeting', 60);
    await redisClient.persist(options, 'greeting');
    await redisClient.deleteKey(options, 'greeting');

    expect(client.expire).toHaveBeenCalledWith('greeting', 60);
    expect(client.persist).toHaveBeenCalledWith('greeting');
    expect(client.del).toHaveBeenCalledWith('greeting');
  });

  it('listPush uses LPUSH for head and RPUSH for tail inserts', async () => {
    const client = createClient();
    const redisClient = new RedisClient();
    const options = { config: createConfig() };

    await redisClient.listPush(options, 'l', ['a', 'b'], true);
    await redisClient.listPush(options, 'l', ['c'], false);

    expect(client.lpush).toHaveBeenCalledWith('l', 'a', 'b');
    expect(client.rpush).toHaveBeenCalledWith('l', 'c');
  });

  it('listSet issues LSET with index and value', async () => {
    const client = createClient();
    const redisClient = new RedisClient();

    await redisClient.listSet({ config: createConfig() }, 'l', 3, 'next');

    expect(client.lset).toHaveBeenCalledWith('l', 3, 'next');
  });

  it('listRemoveAt uses the LSET-sentinel + LREM trick inside MULTI', async () => {
    const client = createClient();
    const redisClient = new RedisClient();

    await redisClient.listRemoveAt({ config: createConfig() }, 'l', 2);

    expect(client.__multi.commands).toHaveLength(2);
    const [lset, lrem] = client.__multi.commands;
    expect(lset.cmd).toBe('lset');
    expect(lset.args[0]).toBe('l');
    expect(lset.args[1]).toBe(2);
    const sentinel = lset.args[2] as string;
    expect(sentinel).toMatch(/^__dbx_deleted__/);
    expect(lrem).toEqual({ cmd: 'lrem', args: ['l', 1, sentinel] });
  });

  it('setAdd / setRemove / zsetAdd / zsetRemove / streamDelete map to redis commands', async () => {
    const client = createClient();
    const redisClient = new RedisClient();
    const options = { config: createConfig() };

    await redisClient.setAdd(options, 's', ['m1', 'm2']);
    await redisClient.setRemove(options, 's', ['m1']);
    await redisClient.zsetAdd(options, 'z', [
      { member: 'a', score: 1 },
      { member: 'b', score: 2.5 }
    ]);
    await redisClient.zsetRemove(options, 'z', ['a']);
    await redisClient.streamDelete(options, 'st', ['1-0', '2-0']);

    expect(client.sadd).toHaveBeenCalledWith('s', 'm1', 'm2');
    expect(client.srem).toHaveBeenCalledWith('s', 'm1');
    expect(client.zadd).toHaveBeenCalledWith('z', 1, 'a', 2.5, 'b');
    expect(client.zrem).toHaveBeenCalledWith('z', 'a');
    expect(client.xdel).toHaveBeenCalledWith('st', '1-0', '2-0');
  });

  it('createKey creates a string atomically with SET NX', async () => {
    const client = createClient();
    const redisClient = new RedisClient();

    await redisClient.createKey({ config: createConfig() }, 'new-key', 'string', 'v');

    expect(client.set).toHaveBeenCalledWith('new-key', 'v', 'NX');
    expect(client.exists).not.toHaveBeenCalled();
  });

  it('createKey rejects existing keys', async () => {
    const client = createClient({
      set: vi.fn().mockResolvedValue(null),
      exists: vi.fn().mockResolvedValue(1)
    });
    const redisClient = new RedisClient();
    const options = { config: createConfig() };

    await expect(redisClient.createKey(options, 'taken', 'string', 'v')).rejects.toThrow(
      /already exists/
    );
    await expect(redisClient.createKey(options, 'taken', 'hash', { a: '1' })).rejects.toThrow(
      /already exists/
    );
    expect(client.hset).not.toHaveBeenCalled();
  });

  it('createKey writes each collection type and applies the optional TTL', async () => {
    const client = createClient();
    const redisClient = new RedisClient();
    const options = { config: createConfig() };

    await redisClient.createKey(options, 'h', 'hash', { f: 'v' });
    await redisClient.createKey(options, 'l', 'list', ['a', 'b']);
    await redisClient.createKey(options, 's', 'set', ['m']);
    await redisClient.createKey(options, 'z', 'zset', [{ member: 'a', score: 3 }]);
    await redisClient.createKey(options, 'st', 'stream', { f: 'v' }, 60);

    expect(client.hset).toHaveBeenCalledWith('h', { f: 'v' });
    expect(client.rpush).toHaveBeenCalledWith('l', 'a', 'b');
    expect(client.sadd).toHaveBeenCalledWith('s', 'm');
    expect(client.zadd).toHaveBeenCalledWith('z', 3, 'a');
    expect(client.xadd).toHaveBeenCalledWith('st', '*', 'f', 'v');
    expect(client.expire).toHaveBeenCalledWith('st', 60);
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
    expect(client.disconnect).toHaveBeenCalledTimes(1);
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

  it('scanAllKeysWithMeta reports truncated=false when the scan completes', async () => {
    createClient({
      scan: vi.fn().mockResolvedValue(['0', ['key1', 'key2']])
    });
    const redisClient = new RedisClient();

    const result = await redisClient.scanAllKeysWithMeta({ config: createConfig() });
    expect(result).toEqual({ keys: ['key1', 'key2'], truncated: false });
  });

  it('scanAllKeysWithMeta trims to maxKeys and reports truncated=true', async () => {
    const client = createClient({
      scan: vi
        .fn()
        .mockResolvedValueOnce(['33', ['a', 'b', 'c']])
        .mockResolvedValueOnce(['44', ['d', 'e']])
    });
    const redisClient = new RedisClient();

    const result = await redisClient.scanAllKeysWithMeta({ config: createConfig() }, '*', 4);
    expect(result.truncated).toBe(true);
    expect(result.keys).toEqual(['a', 'b', 'c', 'd']);
    expect(result.keys).toHaveLength(4);
    expect(client.scan).toHaveBeenCalledTimes(2);
  });

  it('scanAllKeysWithMeta marks truncated when the final batch overshoots even if the cursor wrapped', async () => {
    createClient({
      scan: vi.fn().mockResolvedValue(['0', ['a', 'b', 'c']])
    });
    const redisClient = new RedisClient();

    const result = await redisClient.scanAllKeysWithMeta({ config: createConfig() }, '*', 2);
    expect(result.truncated).toBe(true);
    expect(result.keys).toEqual(['a', 'b']);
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

  it('executeRawCommand rejects pool-polluting and blocking commands before connecting', async () => {
    const client = createClient();
    const redisClient = new RedisClient();
    const options = { config: createConfig() };

    await expect(redisClient.executeRawCommand(options, 'SELECT 3')).rejects.toThrow(/dropdown/i);
    await expect(redisClient.executeRawCommand(options, 'subscribe ch')).rejects.toThrow(/Pub\/Sub/i);
    await expect(redisClient.executeRawCommand(options, 'MULTI')).rejects.toThrow(/transaction/i);
    await expect(redisClient.executeRawCommand(options, 'MONITOR')).rejects.toThrow(/blocks/i);
    await expect(redisClient.executeRawCommand(options, 'BLPOP q 0')).rejects.toThrow(/blocks/i);
    await expect(
      redisClient.executeRawCommand(options, 'XREAD BLOCK 0 STREAMS s $')
    ).rejects.toThrow(/blocks/i);
    expect(client.call).not.toHaveBeenCalled();
    expect(client.connect).not.toHaveBeenCalled();
  });

  it('executeRawCommand executes confirm-class commands (the panel confirms first)', async () => {
    const client = createClient({
      call: vi.fn().mockResolvedValue('OK')
    });
    const redisClient = new RedisClient();

    const res = await redisClient.executeRawCommand({ config: createConfig() }, 'FLUSHDB');
    expect(client.call).toHaveBeenCalledWith('FLUSHDB');
    expect(res).toBe('OK');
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
