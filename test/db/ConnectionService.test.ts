import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConnectionConfig } from '../../src/config/schema';

const { PgPoolMock, pgQueryMock, pgEndMock, pgOnMock } = vi.hoisted(() => ({
  PgPoolMock: vi.fn(),
  pgQueryMock: vi.fn(),
  pgEndMock: vi.fn(),
  pgOnMock: vi.fn()
}));

vi.mock('pg', () => ({ Pool: PgPoolMock, Client: vi.fn() }));
vi.mock('mysql2/promise', () => {
  const createPool = vi.fn();
  const createConnection = vi.fn();
  return { default: { createPool, createConnection }, createPool, createConnection };
});
vi.mock('ioredis', () => ({ default: vi.fn() }));
vi.mock('../../src/db/RedisClient', () => ({ createRedis: vi.fn() }));

import { ConnectionService } from '../../src/db/ConnectionService';
import { createNoopLogger } from '../../src/diagnostics/logger';

function baseConfig(): ConnectionConfig {
  return {
    id: 'c1',
    label: 'test',
    driver: 'postgresql',
    host: 'db.example.com',
    port: 5432,
    database: 'app',
    username: 'dbuser',
    ssl: false,
    sslAllowInvalidCert: false
  };
}

function createService() {
  const manager = {
    getConnection: vi.fn().mockResolvedValue(baseConfig()),
    getPassword: vi.fn().mockResolvedValue('secret'),
    getSshPassword: vi.fn().mockResolvedValue(undefined),
    getSshPassphrase: vi.fn().mockResolvedValue(undefined)
  };
  const tunnelManager = {
    ensureTunnel: vi.fn().mockResolvedValue({ host: 'db.example.com', port: 5432 }),
    dispose: vi.fn(),
    disposeAll: vi.fn()
  };
  const prompts = {
    promptTrust: vi.fn().mockResolvedValue(true),
    promptHostKeyChanged: vi.fn().mockResolvedValue(false)
  };

  const service = new ConnectionService(
    manager as never,
    tunnelManager as never,
    {} as never,
    prompts,
    undefined,
    createNoopLogger()
  );

  return { service, manager, tunnelManager };
}

describe('ConnectionService', () => {
  beforeEach(() => {
    PgPoolMock.mockReset();
    pgQueryMock.mockReset();
    pgEndMock.mockReset();
    pgOnMock.mockReset();
    pgQueryMock.mockResolvedValue({ rows: [] });
    pgEndMock.mockResolvedValue(undefined);
    PgPoolMock.mockImplementation(() => ({ query: pgQueryMock, end: pgEndMock, on: pgOnMock }));
  });

  it('reuses one pool across calls for the same database', async () => {
    const { service } = createService();

    const first = await service.withSql('c1', async (options) => options.pgClient);
    const second = await service.withSql('c1', async (options) => options.pgClient);

    expect(second).toBe(first);
    expect(PgPoolMock).toHaveBeenCalledTimes(1);
  });

  it('configures the pool with limits and runs a health check', async () => {
    const { service } = createService();

    await service.withSql('c1', async () => undefined);

    expect(PgPoolMock).toHaveBeenCalledWith(
      expect.objectContaining({
        max: 4,
        idleTimeoutMillis: 60_000,
        allowExitOnIdle: true,
        connectionTimeoutMillis: 30_000,
        statement_timeout: 30_000
      })
    );
    expect(pgQueryMock).toHaveBeenCalledWith('SELECT 1');
  });

  it('creates the pool only once for concurrent withSql calls', async () => {
    const { service } = createService();
    pgQueryMock.mockImplementation(
      () => new Promise((resolve) => setTimeout(() => resolve({ rows: [] }), 10))
    );

    const [first, second] = await Promise.all([
      service.withSql('c1', async (options) => options.pgClient),
      service.withSql('c1', async (options) => options.pgClient)
    ]);

    expect(first).toBe(second);
    expect(PgPoolMock).toHaveBeenCalledTimes(1);
  });

  it('closes the pool and the ssh tunnel on invalidate', async () => {
    const { service, tunnelManager } = createService();
    await service.withSql('c1', async () => undefined);

    await service.invalidateConnection('c1');

    expect(pgEndMock).toHaveBeenCalledTimes(1);
    expect(tunnelManager.dispose).toHaveBeenCalledWith('c1');
  });

  it('builds a fresh pool after invalidate', async () => {
    const { service } = createService();
    await service.withSql('c1', async () => undefined);
    await service.invalidateConnection('c1');
    await service.withSql('c1', async () => undefined);

    expect(PgPoolMock).toHaveBeenCalledTimes(2);
  });

  it('still disposes the tunnel when closing a pool throws', async () => {
    const { service, tunnelManager } = createService();
    await service.withSql('c1', async () => undefined);
    pgEndMock.mockRejectedValueOnce(new Error('socket hang up'));

    await expect(service.invalidateConnection('c1')).resolves.toBeUndefined();
    expect(tunnelManager.dispose).toHaveBeenCalledWith('c1');
  });

  it('evicts and closes the pool when it emits an error', async () => {
    const { service } = createService();
    await service.withSql('c1', async () => undefined);

    const errorHandler = pgOnMock.mock.calls.find(([event]) => event === 'error')?.[1] as
      | ((error: Error) => void)
      | undefined;
    expect(errorHandler).toBeTypeOf('function');
    errorHandler?.(new Error('idle client error'));

    expect(pgEndMock).toHaveBeenCalledTimes(1);

    await service.withSql('c1', async () => undefined);
    expect(PgPoolMock).toHaveBeenCalledTimes(2);
  });

  it('clearSchemaCache forces cached schema loaders to run again', async () => {
    const { service } = createService();
    const loader = vi.fn().mockResolvedValue(['app']);

    await service.getCachedSchema('c1:databases', loader);
    await service.getCachedSchema('c1:databases', loader);
    expect(loader).toHaveBeenCalledTimes(1);

    service.clearSchemaCache();

    await service.getCachedSchema('c1:databases', loader);
    expect(loader).toHaveBeenCalledTimes(2);
  });
});
