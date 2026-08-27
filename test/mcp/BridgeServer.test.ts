import { afterEach, describe, expect, it, vi } from 'vitest';
import { AT_SERIES_TOKEN_HEADER } from '@at-series/mcp-hub';
import { createBridgeRequestHandler } from '../../src/mcp/BridgeServer';

describe('BridgeRequestHandler', () => {
  const mockServices = {
    connectionManager: {
      listConnections: vi.fn().mockResolvedValue([
        {
          id: 'conn-pg',
          label: 'Postgres Prod',
          driver: 'postgresql',
          host: '10.0.0.1',
          port: 5432,
          database: 'app'
        }
      ]),
      getConnection: vi.fn().mockResolvedValue({
        id: 'conn-pg',
        label: 'Postgres Prod',
        driver: 'postgresql',
        host: '10.0.0.1',
        port: 5432,
        database: 'app'
      })
    },
    connectionService: {
      withSql: vi.fn(async (_id, fn) => fn({} as any)),
      withRedis: vi.fn(async (_id, fn) => fn({} as any))
    },
    createDbClient: vi.fn().mockReturnValue({
      executeQuery: vi.fn().mockResolvedValue({
        columns: [{ name: 'val', dataType: 'int' }],
        rows: [{ val: 42 }],
        rowCount: 1,
        truncated: false
      }),
      listDatabases: vi.fn().mockResolvedValue(['app', 'analytics']),
      listTables: vi.fn().mockResolvedValue(['users', 'orders']),
      getTableStructure: vi.fn().mockResolvedValue({
        columns: [{ name: 'id', dataType: 'int', nullable: false }],
        indexes: [],
        foreignKeys: [],
        primaryKeyColumns: ['id']
      })
    }),
    redisClient: {
      scanKeys: vi.fn().mockResolvedValue({ keys: ['user:1', 'user:2'], cursor: '0' }),
      getKey: vi.fn().mockResolvedValue({
        key: 'user:1',
        type: 'string',
        value: '{"name":"Alice"}',
        ttl: 3600,
        truncated: false
      }),
      setKey: vi.fn().mockResolvedValue(undefined),
      xadd: vi.fn().mockResolvedValue('1712345678000-0'),
      publish: vi.fn().mockResolvedValue(2)
    },
    slowQueryService: {
      getDiagnostics: vi.fn().mockResolvedValue({
        processes: [],
        slowQueries: [],
        hasDigestSupport: true
      })
    },
    schemaDiffService: {
      compareSchemas: vi.fn().mockResolvedValue({
        sourceDatabase: 'src',
        targetDatabase: 'tgt',
        driver: 'postgresql',
        tables: [],
        migrationSql: '-- diff'
      })
    }
  };

  const handler = createBridgeRequestHandler({
    services: mockServices as any,
    token: 'test-token-12345',
    bridgeId: 'bridge-test',
    hostApp: 'cursor',
    pluginVersion: '0.3.3'
  });

  it('rejects unauthorized requests without valid token', async () => {
    const res = await handler({
      method: 'GET',
      path: '/health',
      headers: {}
    });
    expect(res.status).toBe(401);
  });

  it('responds to /health and /tools with valid token', async () => {
    const healthRes = await handler({
      method: 'GET',
      path: '/health',
      headers: { [AT_SERIES_TOKEN_HEADER]: 'test-token-12345' }
    });
    expect(healthRes.status).toBe(200);
    expect((healthRes.body as any).ok).toBe(true);
    expect((healthRes.body as any).pluginId).toBe('at.database');

    const toolsRes = await handler({
      method: 'GET',
      path: '/tools',
      headers: { [AT_SERIES_TOKEN_HEADER]: 'test-token-12345' }
    });
    expect(toolsRes.status).toBe(200);
    expect((toolsRes.body as any).tools.length).toBeGreaterThanOrEqual(10);
  });

  it('handles /invoke for db_list_connections and db_execute_query', async () => {
    const listRes = await handler({
      method: 'POST',
      path: '/invoke',
      headers: {
        'Content-Type': 'application/json',
        [AT_SERIES_TOKEN_HEADER]: 'test-token-12345'
      },
      body: JSON.stringify({ name: 'db_list_connections', arguments: {} })
    });
    expect(listRes.status).toBe(200);
    expect((listRes.body as any).ok).toBe(true);
    expect((listRes.body as any).result[0].id).toBe('conn-pg');

    const queryRes = await handler({
      method: 'POST',
      path: '/invoke',
      headers: {
        'Content-Type': 'application/json',
        [AT_SERIES_TOKEN_HEADER]: 'test-token-12345'
      },
      body: JSON.stringify({
        name: 'db_execute_query',
        arguments: { connectionId: 'conn-pg', sql: 'SELECT 42 as val;' }
      })
    });
    expect(queryRes.status).toBe(200);
    expect((queryRes.body as any).ok).toBe(true);
    expect((queryRes.body as any).result.rows[0].val).toBe(42);
  });

  it('handles /invoke for Redis tools', async () => {
    const redisGetRes = await handler({
      method: 'POST',
      path: '/invoke',
      headers: {
        'Content-Type': 'application/json',
        [AT_SERIES_TOKEN_HEADER]: 'test-token-12345'
      },
      body: JSON.stringify({
        name: 'db_redis_get',
        arguments: { connectionId: 'conn-redis', key: 'user:1' }
      })
    });
    expect(redisGetRes.status).toBe(200);
    expect((redisGetRes.body as any).ok).toBe(true);
    expect((redisGetRes.body as any).result.value).toContain('Alice');

    const redisXaddRes = await handler({
      method: 'POST',
      path: '/invoke',
      headers: {
        'Content-Type': 'application/json',
        [AT_SERIES_TOKEN_HEADER]: 'test-token-12345'
      },
      body: JSON.stringify({
        name: 'db_redis_xadd',
        arguments: { connectionId: 'conn-redis', key: 'mystream', fields: { sensor: 'temp', val: '24' } }
      })
    });
    expect(redisXaddRes.status).toBe(200);
    expect((redisXaddRes.body as any).ok).toBe(true);
    expect((redisXaddRes.body as any).result.id).toBe('1712345678000-0');
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('applies a default row limit of 100 to unbounded SELECTs', async () => {
    const dbClient = mockServices.createDbClient();

    const res = await handler({
      method: 'POST',
      path: '/invoke',
      headers: { [AT_SERIES_TOKEN_HEADER]: 'test-token-12345' },
      body: JSON.stringify({
        name: 'db_execute_query',
        arguments: { connectionId: 'conn-pg', sql: 'SELECT * FROM users;' }
      })
    });

    expect(res.status).toBe(200);
    expect((res.body as any).ok).toBe(true);
    // Assert the effective limit only; the exact wrapping strategy belongs to queryGuard.
    const lastSql = String(dbClient.executeQuery.mock.calls.at(-1)![1]);
    expect(lastSql).toContain('SELECT * FROM users');
    expect(lastSql).toMatch(/LIMIT 100\s*$/);
  });

  it('clamps requested limits to 1000 and ignores non-finite values', async () => {
    const dbClient = mockServices.createDbClient();

    await handler({
      method: 'POST',
      path: '/invoke',
      headers: { [AT_SERIES_TOKEN_HEADER]: 'test-token-12345' },
      body: JSON.stringify({
        name: 'db_execute_query',
        arguments: { connectionId: 'conn-pg', sql: 'SELECT * FROM users', limit: 99999 }
      })
    });
    expect(String(dbClient.executeQuery.mock.calls.at(-1)![1])).toMatch(/LIMIT 1000\s*$/);

    await handler({
      method: 'POST',
      path: '/invoke',
      headers: { [AT_SERIES_TOKEN_HEADER]: 'test-token-12345' },
      body: JSON.stringify({
        name: 'db_execute_query',
        arguments: { connectionId: 'conn-pg', sql: 'SELECT * FROM users', limit: 'lots' }
      })
    });
    expect(String(dbClient.executeQuery.mock.calls.at(-1)![1])).toMatch(/LIMIT 100\s*$/);
  });

  it('slices returned rows down to the effective limit', async () => {
    const dbClient = mockServices.createDbClient();
    dbClient.executeQuery.mockResolvedValueOnce({
      columns: [{ name: 'val', dataType: 'int' }],
      rows: Array.from({ length: 5 }, (_, i) => ({ val: i })),
      rowCount: 5,
      truncated: false
    });

    const res = await handler({
      method: 'POST',
      path: '/invoke',
      headers: { [AT_SERIES_TOKEN_HEADER]: 'test-token-12345' },
      body: JSON.stringify({
        name: 'db_execute_query',
        arguments: { connectionId: 'conn-pg', sql: 'SELECT * FROM users', limit: 2 }
      })
    });

    expect((res.body as any).ok).toBe(true);
    expect((res.body as any).result.rows).toHaveLength(2);
    expect((res.body as any).result.truncated).toBe(true);
  });

  it('fails tool invocations that exceed the 30s timeout', async () => {
    vi.useFakeTimers();
    const dbClient = mockServices.createDbClient();
    dbClient.executeQuery.mockReturnValueOnce(new Promise(() => {}));

    const pending = handler({
      method: 'POST',
      path: '/invoke',
      headers: { [AT_SERIES_TOKEN_HEADER]: 'test-token-12345' },
      body: JSON.stringify({
        name: 'db_execute_query',
        arguments: { connectionId: 'conn-pg', sql: 'SELECT pg_sleep(9999)' }
      })
    });

    await vi.advanceTimersByTimeAsync(30_001);
    const res = await pending;

    expect(res.status).toBe(200);
    expect((res.body as any).ok).toBe(false);
    expect((res.body as any).error.message).toContain('timed out');
  });

  it('handles /invoke for slow query and schema diff', async () => {
    const diagRes = await handler({
      method: 'POST',
      path: '/invoke',
      headers: { [AT_SERIES_TOKEN_HEADER]: 'test-token-12345' },
      body: JSON.stringify({
        name: 'db_get_slow_queries',
        arguments: { connectionId: 'conn-pg' }
      })
    });
    expect(diagRes.status).toBe(200);
    expect((diagRes.body as any).ok).toBe(true);

    const diffRes = await handler({
      method: 'POST',
      path: '/invoke',
      headers: { [AT_SERIES_TOKEN_HEADER]: 'test-token-12345' },
      body: JSON.stringify({
        name: 'db_compare_schemas',
        arguments: {
          sourceConnectionId: 'conn-pg',
          sourceDatabase: 'db1',
          targetConnectionId: 'conn-pg',
          targetDatabase: 'db2'
        }
      })
    });
    expect(diffRes.status).toBe(200);
    expect((diffRes.body as any).ok).toBe(true);
  });
});
