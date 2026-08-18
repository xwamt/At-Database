import { describe, expect, it, vi } from 'vitest';
import { RedisClient } from '../../src/db/RedisClient';
import type { ConnectionConfig } from '../../src/config/schema';

describe('RedisClient Stream operations', () => {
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

  it('xadd calls client.xadd with formatted arguments', async () => {
    const xaddMock = vi.fn().mockResolvedValue('1712345678000-0');
    const mockRedis = {
      xadd: xaddMock
    } as any;

    const client = new RedisClient();
    const result = await client.xadd(
      { config, redis: mockRedis, pooledDatabase: '0' },
      'mystream',
      { sensor: 'temp', value: '23.5' },
      '*',
      { maxlen: 500, approximate: true }
    );

    expect(result).toBe('1712345678000-0');
    expect(xaddMock).toHaveBeenCalledWith(
      'mystream',
      'MAXLEN',
      '~',
      500,
      '*',
      'sensor',
      'temp',
      'value',
      '23.5'
    );
  });

  it('xrange retrieves and parses stream entries', async () => {
    const xrangeMock = vi.fn().mockResolvedValue([
      ['1712345678000-0', ['sensor', 'temp', 'value', '23.5']],
      ['1712345678001-0', ['sensor', 'humidity', 'value', '60']]
    ]);
    const mockRedis = {
      xrange: xrangeMock
    } as any;

    const client = new RedisClient();
    const result = await client.xrange(
      { config, redis: mockRedis, pooledDatabase: '0' },
      'mystream',
      '-',
      '+',
      50
    );

    expect(result).toEqual([
      { id: '1712345678000-0', fields: { sensor: 'temp', value: '23.5' } },
      { id: '1712345678001-0', fields: { sensor: 'humidity', value: '60' } }
    ]);
    expect(xrangeMock).toHaveBeenCalledWith('mystream', '-', '+', 'COUNT', 50);
  });

  it('xlen returns stream length', async () => {
    const xlenMock = vi.fn().mockResolvedValue(42);
    const mockRedis = {
      xlen: xlenMock
    } as any;

    const client = new RedisClient();
    const result = await client.xlen(
      { config, redis: mockRedis, pooledDatabase: '0' },
      'mystream'
    );

    expect(result).toBe(42);
    expect(xlenMock).toHaveBeenCalledWith('mystream');
  });

  it('publish calls client.publish', async () => {
    const publishMock = vi.fn().mockResolvedValue(3);
    const mockRedis = {
      publish: publishMock
    } as any;

    const client = new RedisClient();
    const result = await client.publish(
      { config, redis: mockRedis, pooledDatabase: '0' },
      'events',
      '{"action":"login"}'
    );

    expect(result).toBe(3);
    expect(publishMock).toHaveBeenCalledWith('events', '{"action":"login"}');
  });
});
