import { afterEach, describe, expect, it, vi } from 'vitest';
import { AT_SERIES_TOKEN_HEADER } from '@at-series/mcp-hub';
import { createBridgeRequestHandler, type BridgeRequest } from '../../src/mcp/BridgeServer';

const CONNECTIONS: Record<string, any> = {
  'conn-pg': {
    id: 'conn-pg',
    label: 'Postgres Prod',
    driver: 'postgresql',
    host: '10.0.0.1',
    port: 5432,
    database: 'app'
  },
  'conn-mysql': {
    id: 'conn-mysql',
    label: 'MySQL Staging',
    driver: 'mysql',
    host: '10.0.0.2',
    port: 3306,
    database: 'app'
  },
  'conn-redis': {
    id: 'conn-redis',
    label: 'Redis Cache',
    driver: 'redis',
    host: '10.0.0.3',
    port: 6379,
    database: '0'
  }
};

function makeServices(overrides: { allowWrite?: boolean } = {}) {
  const dbClient = {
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
    }),
    testConnection: vi.fn().mockResolvedValue(undefined)
  };
  const pooledRedis = {
    del: vi.fn().mockResolvedValue(1),
    expire: vi.fn().mockResolvedValue(1)
  };
  const services = {
    connectionManager: {
      listConnections: vi.fn().mockResolvedValue(Object.values(CONNECTIONS)),
      getConnection: vi.fn(async (id: string) => CONNECTIONS[id])
    },
    connectionService: {
      withSql: vi.fn(async (_id: string, fn: any) => fn({} as any)),
      withRedis: vi.fn(async (_id: string, fn: any) => fn({ redis: pooledRedis } as any))
    },
    createDbClient: vi.fn().mockReturnValue(dbClient),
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
      deleteKey: vi.fn().mockResolvedValue(undefined),
      setTtl: vi.fn().mockResolvedValue(undefined),
      xadd: vi.fn().mockResolvedValue('1712345678000-0'),
      publish: vi.fn().mockResolvedValue(2),
      testConnection: vi.fn().mockResolvedValue(undefined),
      getSlowLogs: vi.fn().mockResolvedValue([{ id: 7, durationUs: 15000, command: 'KEYS *' }]),
      getClientList: vi.fn().mockResolvedValue([{ addr: '127.0.0.1:50000', cmd: 'get' }])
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
    },
    dataExportService: {
      exportTableToCsv: vi.fn().mockResolvedValue('id,name\n1,Alice\n'),
      exportTableToSqlDump: vi.fn().mockResolvedValue('CREATE TABLE users (...);\nINSERT INTO users VALUES (1);')
    },
    isWriteAllowed: vi.fn().mockReturnValue(overrides.allowWrite ?? false)
  };
  return { services, dbClient, pooledRedis };
}

function makeHandler(overrides: { allowWrite?: boolean } = {}) {
  const mocks = makeServices(overrides);
  const handler = createBridgeRequestHandler({
    services: mocks.services as any,
    token: 'test-token-12345',
    bridgeId: 'bridge-test',
    hostApp: 'cursor',
    pluginVersion: '0.3.3'
  });
  const invoke = async (name: string, args: Record<string, unknown> = {}) =>
    handler({
      method: 'POST',
      path: '/invoke',
      headers: { [AT_SERIES_TOKEN_HEADER]: 'test-token-12345' },
      body: JSON.stringify({ name, arguments: args })
    } satisfies BridgeRequest);
  return { handler, invoke, ...mocks };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('BridgeRequestHandler basics', () => {
  it('rejects unauthorized requests without valid token', async () => {
    const { handler } = makeHandler();
    const res = await handler({ method: 'GET', path: '/health', headers: {} });
    expect(res.status).toBe(401);
  });

  it('responds to /health and /tools with valid token', async () => {
    const { handler } = makeHandler();
    const healthRes = await handler({
      method: 'GET',
      path: '/health',
      headers: { [AT_SERIES_TOKEN_HEADER]: 'test-token-12345' }
    });
    expect(healthRes.status).toBe(200);
    expect((healthRes.body as any).ok).toBe(true);
    expect((healthRes.body as any).pluginId).toBe('at.database');
    expect((healthRes.body as any).connectedTargets).toBe(0);
    expect((healthRes.body as any).targets).toEqual([
      {
        id: 'conn-pg',
        name: 'Postgres Prod',
        kind: 'postgresql',
        state: 'configured',
        endpoint: '10.0.0.1:5432',
        meta: { database: 'app' }
      },
      {
        id: 'conn-mysql',
        name: 'MySQL Staging',
        kind: 'mysql',
        state: 'configured',
        endpoint: '10.0.0.2:3306',
        meta: { database: 'app' }
      },
      {
        id: 'conn-redis',
        name: 'Redis Cache',
        kind: 'redis',
        state: 'configured',
        endpoint: '10.0.0.3:6379',
        meta: { database: '0' }
      }
    ]);

    const toolsRes = await handler({
      method: 'GET',
      path: '/tools',
      headers: { [AT_SERIES_TOKEN_HEADER]: 'test-token-12345' }
    });
    expect(toolsRes.status).toBe(200);
    expect((toolsRes.body as any).tools.length).toBe(19);
  });

  it('marks pooled connections as connected in /health.targets', async () => {
    const { handler, services } = makeHandler();
    (services.connectionService as any).getConnectedConnectionIds = vi.fn(() => ['conn-mysql']);

    const healthRes = await handler({
      method: 'GET',
      path: '/health',
      headers: { [AT_SERIES_TOKEN_HEADER]: 'test-token-12345' }
    });
    expect(healthRes.status).toBe(200);
    expect((healthRes.body as any).connectedTargets).toBe(1);
    const mysqlTarget = (healthRes.body as any).targets.find((t: any) => t.id === 'conn-mysql');
    expect(mysqlTarget?.state).toBe('connected');
    const pgTarget = (healthRes.body as any).targets.find((t: any) => t.id === 'conn-pg');
    expect(pgTarget?.state).toBe('configured');
  });

  it('returns UNKNOWN_TOOL with a hint for unrecognized tool names', async () => {
    const { invoke } = makeHandler();
    const res = await invoke('db_frobnicate');
    expect(res.status).toBe(200);
    expect((res.body as any).ok).toBe(false);
    expect((res.body as any).error.code).toBe('UNKNOWN_TOOL');
    expect((res.body as any).error.hint).toContain('/tools');
  });

  it('returns CONNECTION_NOT_FOUND with configured connections in the hint', async () => {
    const { invoke } = makeHandler();
    const res = await invoke('db_query', { connectionId: 'nope', sql: 'SELECT 1' });
    expect((res.body as any).ok).toBe(false);
    expect((res.body as any).error.code).toBe('CONNECTION_NOT_FOUND');
    expect((res.body as any).error.hint).toContain('conn-pg');
    expect((res.body as any).error.hint).toContain('Postgres Prod');
  });
});

describe('db_query / db_execute_query split', () => {
  it('runs read-only statements through db_query', async () => {
    const { invoke } = makeHandler();
    const res = await invoke('db_query', { connectionId: 'conn-pg', sql: 'SELECT 42 as val;' });
    expect((res.body as any).ok).toBe(true);
    expect((res.body as any).result.rows[0].val).toBe(42);
  });

  it('rejects write statements in db_query with READ_ONLY_REJECTED', async () => {
    const { invoke } = makeHandler();
    const res = await invoke('db_query', { connectionId: 'conn-pg', sql: 'DELETE FROM users' });
    expect((res.body as any).ok).toBe(false);
    expect((res.body as any).error.code).toBe('READ_ONLY_REJECTED');
    expect((res.body as any).error.hint).toContain('db_execute_query');
  });

  it('rejects db_execute_query when allowWrite is off', async () => {
    const { invoke, dbClient } = makeHandler({ allowWrite: false });
    const res = await invoke('db_execute_query', { connectionId: 'conn-pg', sql: 'DELETE FROM users' });
    expect((res.body as any).ok).toBe(false);
    expect((res.body as any).error.code).toBe('READ_ONLY_REJECTED');
    expect((res.body as any).error.hint).toContain('atDatabase.mcp.allowWrite');
    expect(dbClient.executeQuery).not.toHaveBeenCalled();
  });

  it('executes writes through db_execute_query when allowWrite is on', async () => {
    const { invoke, dbClient } = makeHandler({ allowWrite: true });
    const res = await invoke('db_execute_query', { connectionId: 'conn-pg', sql: 'DELETE FROM users WHERE id = 1' });
    expect((res.body as any).ok).toBe(true);
    expect(dbClient.executeQuery).toHaveBeenCalled();
  });

  it('rejects SQL tools on redis connections with UNSUPPORTED_DRIVER', async () => {
    const { invoke } = makeHandler();
    const res = await invoke('db_query', { connectionId: 'conn-redis', sql: 'SELECT 1' });
    expect((res.body as any).ok).toBe(false);
    expect((res.body as any).error.code).toBe('UNSUPPORTED_DRIVER');
  });
});

describe('limits and timeouts', () => {
  it('applies a default row limit of 100 to unbounded SELECTs', async () => {
    const { invoke, dbClient } = makeHandler();
    const res = await invoke('db_query', { connectionId: 'conn-pg', sql: 'SELECT * FROM users;' });
    expect((res.body as any).ok).toBe(true);
    // Assert the effective limit only; the exact wrapping strategy belongs to queryGuard.
    const lastSql = String(dbClient.executeQuery.mock.calls.at(-1)![1]);
    expect(lastSql).toContain('SELECT * FROM users');
    expect(lastSql).toMatch(/LIMIT 100\s*$/);
  });

  it('clamps requested limits to 10000 and ignores non-finite values', async () => {
    const { invoke, dbClient } = makeHandler();
    await invoke('db_query', { connectionId: 'conn-pg', sql: 'SELECT * FROM users', limit: 99999 });
    expect(String(dbClient.executeQuery.mock.calls.at(-1)![1])).toMatch(/LIMIT 10000\s*$/);

    await invoke('db_query', { connectionId: 'conn-pg', sql: 'SELECT * FROM users', limit: 'lots' });
    expect(String(dbClient.executeQuery.mock.calls.at(-1)![1])).toMatch(/LIMIT 100\s*$/);
  });

  it('slices returned rows down to the effective limit', async () => {
    const { invoke, dbClient } = makeHandler();
    dbClient.executeQuery.mockResolvedValueOnce({
      columns: [{ name: 'val', dataType: 'int' }],
      rows: Array.from({ length: 5 }, (_, i) => ({ val: i })),
      rowCount: 5,
      truncated: false
    });
    const res = await invoke('db_query', { connectionId: 'conn-pg', sql: 'SELECT * FROM users', limit: 2 });
    expect((res.body as any).ok).toBe(true);
    expect((res.body as any).result.rows).toHaveLength(2);
    expect((res.body as any).result.truncated).toBe(true);
  });

  it('fails tool invocations that exceed the 30s timeout with a TIMEOUT code', async () => {
    vi.useFakeTimers();
    const { invoke, dbClient } = makeHandler();
    dbClient.executeQuery.mockReturnValueOnce(new Promise(() => {}));

    const pending = invoke('db_query', { connectionId: 'conn-pg', sql: 'SELECT pg_sleep(9999)' });
    await vi.advanceTimersByTimeAsync(30_001);
    const res = await pending;

    expect(res.status).toBe(200);
    expect((res.body as any).ok).toBe(false);
    expect((res.body as any).error.code).toBe('TIMEOUT');
    expect((res.body as any).error.message).toContain('timed out');
    expect((res.body as any).error.hint).toContain('db_get_slow_queries');
  });
});

describe('new SQL tools', () => {
  it('samples rows with a clamped limit and quoted identifier', async () => {
    const { invoke, dbClient } = makeHandler();
    const res = await invoke('db_sample_rows', { connectionId: 'conn-pg', table: 'users', limit: 500 });
    expect((res.body as any).ok).toBe(true);
    const sql = String(dbClient.executeQuery.mock.calls.at(-1)![1]);
    expect(sql).toContain('"users"');
    expect(sql).toMatch(/LIMIT 100$/);
  });

  it('requires table for db_sample_rows', async () => {
    const { invoke } = makeHandler();
    const res = await invoke('db_sample_rows', { connectionId: 'conn-pg' });
    expect((res.body as any).error.code).toBe('INVALID_ARGUMENT');
  });

  it('explains queries with EXPLAIN (ANALYZE, BUFFERS) for postgres when analyze is set', async () => {
    const { invoke, dbClient } = makeHandler();
    const res = await invoke('db_explain_query', { connectionId: 'conn-pg', sql: 'SELECT 1', analyze: true });
    expect((res.body as any).ok).toBe(true);
    expect(String(dbClient.executeQuery.mock.calls.at(-1)![1])).toMatch(/^EXPLAIN \(ANALYZE, BUFFERS\) /);
  });

  it('flags analyzeIgnored for mysql explain and rejects write statements', async () => {
    const { invoke, dbClient } = makeHandler();
    const res = await invoke('db_explain_query', { connectionId: 'conn-mysql', sql: 'SELECT 1', analyze: true });
    expect((res.body as any).ok).toBe(true);
    expect((res.body as any).result.analyzeIgnored).toBe(true);
    expect(String(dbClient.executeQuery.mock.calls.at(-1)![1])).toMatch(/^EXPLAIN SELECT 1$/);

    const rejected = await invoke('db_explain_query', { connectionId: 'conn-pg', sql: 'DELETE FROM users' });
    expect((rejected.body as any).error.code).toBe('READ_ONLY_REJECTED');
  });

  it('tests connections and reports latency', async () => {
    const { invoke, dbClient } = makeHandler();
    const res = await invoke('db_test_connection', { connectionId: 'conn-pg' });
    expect((res.body as any).ok).toBe(true);
    expect((res.body as any).result.ok).toBe(true);
    expect((res.body as any).result.driver).toBe('postgresql');
    expect(typeof (res.body as any).result.latencyMs).toBe('number');
    expect(dbClient.testConnection).toHaveBeenCalled();
  });

  it('tests redis connections through the redis client', async () => {
    const { invoke, services } = makeHandler();
    const res = await invoke('db_test_connection', { connectionId: 'conn-redis' });
    expect((res.body as any).result.driver).toBe('redis');
    expect(services.redisClient.testConnection).toHaveBeenCalled();
  });

  it('exports tables as csv through DataExportService', async () => {
    const { invoke, services } = makeHandler();
    const res = await invoke('db_export_table', { connectionId: 'conn-pg', database: 'app', table: 'users' });
    expect((res.body as any).ok).toBe(true);
    expect((res.body as any).result.format).toBe('csv');
    expect((res.body as any).result.content).toContain('Alice');
    expect((res.body as any).result.truncated).toBe(false);
    expect(services.dataExportService.exportTableToCsv).toHaveBeenCalledWith('conn-pg', 'postgresql', 'app', 'users');
  });

  it('exports tables as sql dumps and honors includeDdl/includeData flags', async () => {
    const { invoke, services } = makeHandler();
    const res = await invoke('db_export_table', {
      connectionId: 'conn-pg',
      table: 'users',
      format: 'sql',
      includeData: false
    });
    expect((res.body as any).result.format).toBe('sql');
    expect(services.dataExportService.exportTableToSqlDump).toHaveBeenCalledWith(
      'conn-pg',
      'postgresql',
      'app',
      'users',
      { includeDdl: true, includeData: false }
    );
  });

  it('truncates oversized export payloads', async () => {
    const { invoke, services } = makeHandler();
    services.dataExportService.exportTableToCsv.mockResolvedValueOnce('x'.repeat(600 * 1024));
    const res = await invoke('db_export_table', { connectionId: 'conn-pg', table: 'users' });
    expect((res.body as any).result.truncated).toBe(true);
    expect((res.body as any).result.content.length).toBe(512 * 1024);
  });
});

describe('redis tools', () => {
  it('passes the database override through to withRedis', async () => {
    const { invoke, services } = makeHandler();
    await invoke('db_redis_get', { connectionId: 'conn-redis', key: 'user:1', database: 3 });
    expect(services.connectionService.withRedis).toHaveBeenCalledWith(
      'conn-redis',
      expect.any(Function),
      { database: '3' }
    );

    await invoke('db_redis_scan', { connectionId: 'conn-redis', pattern: 'user:*' });
    expect(services.connectionService.withRedis).toHaveBeenLastCalledWith(
      'conn-redis',
      expect.any(Function),
      undefined
    );
  });

  it('rejects invalid database indexes with INVALID_ARGUMENT', async () => {
    const { invoke } = makeHandler();
    const res = await invoke('db_redis_get', { connectionId: 'conn-redis', key: 'k', database: -2 });
    expect((res.body as any).error.code).toBe('INVALID_ARGUMENT');
  });

  it('deletes keys and reports the removed count from the pooled session', async () => {
    const { invoke, pooledRedis } = makeHandler();
    pooledRedis.del.mockResolvedValueOnce(0);
    const res = await invoke('db_redis_delete', { connectionId: 'conn-redis', key: 'missing' });
    expect((res.body as any).ok).toBe(true);
    expect((res.body as any).result.deleted).toBe(0);
    expect(pooledRedis.del).toHaveBeenCalledWith('missing');
  });

  it('requires key for db_redis_delete', async () => {
    const { invoke } = makeHandler();
    const res = await invoke('db_redis_delete', { connectionId: 'conn-redis' });
    expect((res.body as any).error.code).toBe('INVALID_ARGUMENT');
  });

  it('applies TTLs and reports applied:false for missing keys', async () => {
    const { invoke, pooledRedis } = makeHandler();
    const ok = await invoke('db_redis_expire', { connectionId: 'conn-redis', key: 'user:1', seconds: 60 });
    expect((ok.body as any).result.applied).toBe(true);
    expect(pooledRedis.expire).toHaveBeenCalledWith('user:1', 60);

    pooledRedis.expire.mockResolvedValueOnce(0);
    const missed = await invoke('db_redis_expire', { connectionId: 'conn-redis', key: 'nope', seconds: 60 });
    expect((missed.body as any).result.applied).toBe(false);
  });

  it('rejects non-positive TTL seconds', async () => {
    const { invoke } = makeHandler();
    const res = await invoke('db_redis_expire', { connectionId: 'conn-redis', key: 'k', seconds: 0 });
    expect((res.body as any).error.code).toBe('INVALID_ARGUMENT');
  });

  it('handles xadd and publish', async () => {
    const { invoke } = makeHandler();
    const xaddRes = await invoke('db_redis_xadd', {
      connectionId: 'conn-redis',
      key: 'mystream',
      fields: { sensor: 'temp', val: '24' }
    });
    expect((xaddRes.body as any).result.id).toBe('1712345678000-0');

    const pubRes = await invoke('db_redis_publish', { connectionId: 'conn-redis', channel: 'ch', message: 'hi' });
    expect((pubRes.body as any).result.receivers).toBe(2);
  });
});

describe('diagnostics tools', () => {
  it('routes db_get_slow_queries to SlowQueryService for SQL drivers', async () => {
    const { invoke, services } = makeHandler();
    const res = await invoke('db_get_slow_queries', { connectionId: 'conn-pg' });
    expect((res.body as any).ok).toBe(true);
    expect(services.slowQueryService.getDiagnostics).toHaveBeenCalledWith('conn-pg', 'postgresql');
  });

  it('returns SLOWLOG entries and client list for redis connections', async () => {
    const { invoke, services } = makeHandler();
    const res = await invoke('db_get_slow_queries', { connectionId: 'conn-redis', count: 9999 });
    expect((res.body as any).ok).toBe(true);
    expect((res.body as any).result.driver).toBe('redis');
    expect((res.body as any).result.slowLogs[0].command).toBe('KEYS *');
    expect((res.body as any).result.clients).toHaveLength(1);
    // Count is clamped to the Redis SLOWLOG window.
    expect(services.redisClient.getSlowLogs).toHaveBeenCalledWith(expect.anything(), 128);
  });

  it('handles schema diff', async () => {
    const { invoke } = makeHandler();
    const res = await invoke('db_compare_schemas', {
      sourceConnectionId: 'conn-pg',
      sourceDatabase: 'db1',
      targetConnectionId: 'conn-pg',
      targetDatabase: 'db2'
    });
    expect(res.status).toBe(200);
    expect((res.body as any).ok).toBe(true);
  });
});
