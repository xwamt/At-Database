import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConnectionConfig } from '../../src/config/schema';

const { PgClientMock, pgConnectMock, pgEndMock } = vi.hoisted(() => ({
  PgClientMock: vi.fn(),
  pgConnectMock: vi.fn(),
  pgEndMock: vi.fn()
}));

vi.mock('pg', () => ({ Client: PgClientMock }));
vi.mock('mysql2/promise', () => ({ default: { createConnection: vi.fn() } }));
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
    PgClientMock.mockReset();
    pgConnectMock.mockReset();
    pgEndMock.mockReset();
    pgConnectMock.mockResolvedValue(undefined);
    pgEndMock.mockResolvedValue(undefined);
    PgClientMock.mockImplementation(() => ({ connect: pgConnectMock, end: pgEndMock }));
  });

  it('reuses one pooled client across calls for the same database', async () => {
    const { service } = createService();

    const first = await service.withSql('c1', async (options) => options.pgClient);
    const second = await service.withSql('c1', async (options) => options.pgClient);

    expect(second).toBe(first);
    expect(PgClientMock).toHaveBeenCalledTimes(1);
  });

  it('closes the pooled client and the ssh tunnel on invalidate', async () => {
    const { service, tunnelManager } = createService();
    await service.withSql('c1', async () => undefined);

    await service.invalidateConnection('c1');

    expect(pgEndMock).toHaveBeenCalledTimes(1);
    expect(tunnelManager.dispose).toHaveBeenCalledWith('c1');
  });

  it('builds a fresh client after invalidate', async () => {
    const { service } = createService();
    await service.withSql('c1', async () => undefined);
    await service.invalidateConnection('c1');
    await service.withSql('c1', async () => undefined);

    expect(PgClientMock).toHaveBeenCalledTimes(2);
  });

  it('still disposes the tunnel when closing a pooled client throws', async () => {
    const { service, tunnelManager } = createService();
    await service.withSql('c1', async () => undefined);
    pgEndMock.mockRejectedValueOnce(new Error('socket hang up'));

    await expect(service.invalidateConnection('c1')).resolves.toBeUndefined();
    expect(tunnelManager.dispose).toHaveBeenCalledWith('c1');
  });
});
