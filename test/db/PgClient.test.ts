// Integration tests requiring local PostgreSQL: test/db/PgClient.integration.test.ts (manual)

import { describe, expect, it, vi } from 'vitest';
import type { Client, Pool } from 'pg';
import type { ConnectionConfig } from '../../src/config/schema';
import { PgClient } from '../../src/db/PgClient';
import { ensureSelectLimit } from '../../src/db/queryGuard';

function createConfig(): ConnectionConfig {
  return {
    id: 'pg-1',
    label: 'pg',
    driver: 'postgresql',
    host: '127.0.0.1',
    port: 5432,
    database: 'app',
    username: 'postgres',
    ssl: false,
    sslAllowInvalidCert: false
  };
}

describe('PgClient query guard integration', () => {
  it('uses ensureSelectLimit for SELECT queries', () => {
    expect(ensureSelectLimit('SELECT 1')).toBe(
      'SELECT * FROM (SELECT 1) AS atdb_limited LIMIT 1000'
    );
  });
});

describe('PgClient', () => {
  it('runs a single guarded query without an automatic COUNT', async () => {
    const query = vi.fn().mockResolvedValue({
      rows: [{ id: 1 }],
      fields: [{ name: 'id', dataTypeID: 23 }],
      rowCount: 1
    });
    const client = new PgClient();

    const result = await client.executeQuery(
      {
        config: createConfig(),
        pgClient: { query } as unknown as Client,
        pooledDatabase: 'app'
      },
      'SELECT * FROM users'
    );

    expect(query).toHaveBeenCalledTimes(1);
    expect(query).toHaveBeenCalledWith(
      'SELECT * FROM (SELECT * FROM users) AS atdb_limited LIMIT 1000',
      []
    );
    expect(result.columns).toEqual([{ name: 'id', dataType: '23' }]);
    expect(result.rows).toEqual([{ id: 1 }]);
    expect(result.rowCount).toBe(1);
    expect(result.totalCount).toBeUndefined();
    expect(result.truncated).toBe(false);
  });

  it('caps result rows at 5000 and marks them truncated', async () => {
    const manyRows = Array.from({ length: 5001 }, (_, i) => ({ id: i }));
    const query = vi.fn().mockResolvedValue({
      rows: manyRows,
      fields: [{ name: 'id', dataTypeID: 23 }],
      rowCount: manyRows.length
    });
    const client = new PgClient();

    const result = await client.executeQuery(
      {
        config: createConfig(),
        pgClient: { query } as unknown as Client,
        pooledDatabase: 'app'
      },
      'SELECT * FROM users LIMIT 50000'
    );

    expect(result.rows).toHaveLength(5000);
    expect(result.rowCount).toBe(5000);
    expect(result.truncated).toBe(true);
  });

  it('marks results truncated when they hit the default guard limit', async () => {
    const rows = Array.from({ length: 1000 }, (_, i) => ({ id: i }));
    const query = vi.fn().mockResolvedValue({
      rows,
      fields: [{ name: 'id', dataTypeID: 23 }],
      rowCount: rows.length
    });
    const client = new PgClient();

    const result = await client.executeQuery(
      {
        config: createConfig(),
        pgClient: { query } as unknown as Client,
        pooledDatabase: 'app'
      },
      'SELECT * FROM users'
    );

    expect(result.rows).toHaveLength(1000);
    expect(result.truncated).toBe(true);
  });

  it('pins one pool connection for transactions', async () => {
    const pinned = { query: vi.fn().mockResolvedValue({ rows: [] }), release: vi.fn() };
    const pool = {
      totalCount: 0,
      query: vi.fn(),
      connect: vi.fn().mockResolvedValue(pinned)
    };
    const client = new PgClient();

    await client.executeTransaction(
      {
        config: createConfig(),
        pgClient: pool as unknown as Pool,
        pooledDatabase: 'app'
      },
      [{ sql: 'UPDATE users SET name = $1 WHERE id = $2', params: ['new-name', 1] }]
    );

    expect(pool.connect).toHaveBeenCalledTimes(1);
    expect(pinned.query).toHaveBeenNthCalledWith(1, 'BEGIN', []);
    expect(pinned.query).toHaveBeenNthCalledWith(2, 'UPDATE users SET name = $1 WHERE id = $2', [
      'new-name',
      1
    ]);
    expect(pinned.query).toHaveBeenNthCalledWith(3, 'COMMIT', []);
    expect(pinned.release).toHaveBeenCalledTimes(1);
    expect(pool.query).not.toHaveBeenCalled();
  });
});
