import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Pool } from 'mysql2/promise';
import type { ConnectionConfig } from '../../src/config/schema';
import { MysqlClient } from '../../src/db/MysqlClient';

const { createConnectionMock, createPoolMock } = vi.hoisted(() => ({
  createConnectionMock: vi.fn(),
  createPoolMock: vi.fn()
}));

vi.mock('mysql2/promise', () => ({
  default: {
    createConnection: createConnectionMock,
    createPool: createPoolMock
  },
  createConnection: createConnectionMock,
  createPool: createPoolMock
}));

function createConfig(): ConnectionConfig {
  return {
    id: 'mysql-1',
    label: 'mysql',
    driver: 'mysql',
    host: '127.0.0.1',
    port: 3306,
    database: 'app',
    username: 'root',
    ssl: false,
    sslAllowInvalidCert: false
  };
}

describe('MysqlClient', () => {
  beforeEach(() => {
    createConnectionMock.mockReset();
    createPoolMock.mockReset();
  });

  it('applies query guard limit and driver timeout without an automatic COUNT', async () => {
    const connection = {
      query: vi.fn().mockResolvedValueOnce([[{ id: 1 }], [{ name: 'id', columnType: 3 }]]),
      execute: vi.fn(),
      end: vi.fn().mockResolvedValue(undefined)
    };
    createConnectionMock.mockResolvedValue(connection);

    const client = new MysqlClient();
    const result = await client.executeQuery({ config: createConfig() }, 'SELECT * FROM users');

    expect(connection.query).toHaveBeenCalledTimes(1);
    expect(connection.query).toHaveBeenCalledWith(
      { sql: 'SELECT * FROM (SELECT * FROM users) AS atdb_limited LIMIT 1000', timeout: 30_000 },
      []
    );
    expect(result.columns).toEqual([{ name: 'id', dataType: '3' }]);
    expect(result.rows).toEqual([{ id: 1 }]);
    expect(result.rowCount).toBe(1);
    expect(result.totalCount).toBeUndefined();
    expect(result.truncated).toBe(false);
    expect(connection.end).toHaveBeenCalledTimes(1);
  });

  it('passes the caller timeout through to the driver query', async () => {
    const connection = {
      query: vi.fn().mockResolvedValueOnce([[], []]),
      execute: vi.fn(),
      end: vi.fn().mockResolvedValue(undefined)
    };
    createConnectionMock.mockResolvedValue(connection);

    const client = new MysqlClient();
    await client.executeQuery({ config: createConfig(), timeoutMs: 5000 }, 'SELECT 1');

    expect(connection.query).toHaveBeenCalledWith(
      { sql: 'SELECT * FROM (SELECT 1) AS atdb_limited LIMIT 1000', timeout: 5000 },
      []
    );
  });

  it('caps result rows at 5000 and marks them truncated', async () => {
    const manyRows = Array.from({ length: 5001 }, (_, i) => ({ id: i }));
    const connection = {
      query: vi.fn().mockResolvedValueOnce([manyRows, [{ name: 'id', columnType: 3 }]]),
      execute: vi.fn(),
      end: vi.fn().mockResolvedValue(undefined)
    };
    createConnectionMock.mockResolvedValue(connection);

    const client = new MysqlClient();
    const result = await client.executeQuery(
      { config: createConfig() },
      'SELECT * FROM users LIMIT 50000'
    );

    expect(result.rows).toHaveLength(5000);
    expect(result.rowCount).toBe(5000);
    expect(result.truncated).toBe(true);
  });

  it('returns affected row count for executeUpdate', async () => {
    const connection = {
      query: vi.fn(),
      execute: vi.fn().mockResolvedValue([{ affectedRows: 2 }]),
      end: vi.fn().mockResolvedValue(undefined)
    };
    createConnectionMock.mockResolvedValue(connection);

    const client = new MysqlClient();
    const affected = await client.executeUpdate(
      { config: createConfig() },
      'UPDATE users SET name = ? WHERE id = ?',
      ['new-name', 1]
    );

    expect(connection.execute).toHaveBeenCalledWith(
      'UPDATE users SET name = ? WHERE id = ?',
      ['new-name', 1]
    );
    expect(affected).toBe(2);
  });

  it('pins one pool connection for transactions', async () => {
    const pinned = {
      query: vi.fn().mockResolvedValue([[], []]),
      execute: vi.fn().mockResolvedValue([{ affectedRows: 1 }]),
      release: vi.fn()
    };
    const pool = {
      query: vi.fn(),
      execute: vi.fn(),
      getConnection: vi.fn().mockResolvedValue(pinned)
    };

    const client = new MysqlClient();
    await client.executeTransaction(
      {
        config: createConfig(),
        mysqlConnection: pool as unknown as Pool,
        pooledDatabase: 'app'
      },
      [{ sql: 'UPDATE users SET name = ? WHERE id = ?', params: ['new-name', 1] }]
    );

    expect(pool.getConnection).toHaveBeenCalledTimes(1);
    expect(pinned.query).toHaveBeenNthCalledWith(1, 'BEGIN');
    expect(pinned.execute).toHaveBeenCalledWith('UPDATE users SET name = ? WHERE id = ?', [
      'new-name',
      1
    ]);
    expect(pinned.query).toHaveBeenNthCalledWith(2, 'COMMIT');
    expect(pinned.release).toHaveBeenCalledTimes(1);
    expect(pool.query).not.toHaveBeenCalled();
    expect(createConnectionMock).not.toHaveBeenCalled();
  });

  it('lists tables when information_schema returns uppercase column names', async () => {
    const connection = {
      query: vi.fn().mockResolvedValueOnce([
        [
          { TABLE_NAME: 'users', TABLE_TYPE: 'BASE TABLE' },
          { TABLE_NAME: 'orders', TABLE_TYPE: 'BASE TABLE' },
          { TABLE_NAME: 'v_orders', TABLE_TYPE: 'VIEW' }
        ]
      ]),
      execute: vi.fn(),
      end: vi.fn().mockResolvedValue(undefined)
    };
    createConnectionMock.mockResolvedValue(connection);

    const client = new MysqlClient();
    const tables = await client.listTables({ config: createConfig() }, 'app');

    expect(tables).toEqual([
      { name: 'users', type: 'table' },
      { name: 'orders', type: 'table' },
      { name: 'v_orders', type: 'view' }
    ]);
    expect(connection.query).toHaveBeenCalledWith(
      expect.stringContaining("IN ('BASE TABLE', 'VIEW')"),
      ['app']
    );
  });

  it('lists databases and table metadata', async () => {
    const connection = {
      query: vi
        .fn()
        .mockResolvedValueOnce([[{ Database: 'app' }, { Database: 'mysql' }]])
        .mockResolvedValueOnce([[{ table_name: 'users', table_type: 'BASE TABLE' }]])
        .mockResolvedValueOnce([[{ column_name: 'id', data_type: 'bigint' }]]),
      execute: vi.fn(),
      end: vi.fn().mockResolvedValue(undefined)
    };
    createConnectionMock.mockResolvedValue(connection);

    const client = new MysqlClient();
    const options = { config: createConfig() };
    const databases = await client.listDatabases(options);
    const tables = await client.listTables(options, 'app');
    const columns = await client.listColumns(options, 'app', 'users');

    expect(databases).toEqual(['app', 'mysql']);
    expect(tables).toEqual([{ name: 'users', type: 'table' }]);
    expect(columns).toEqual([{ name: 'id', dataType: 'bigint' }]);
    expect(connection.query).toHaveBeenNthCalledWith(2, expect.stringContaining('information_schema.tables'), ['app']);
    expect(connection.query).toHaveBeenNthCalledWith(
      3,
      expect.stringContaining('information_schema.columns'),
      ['app', 'users']
    );
  });

  it('loads grouped table structure details', async () => {
    const connection = {
      query: vi
        .fn()
        .mockResolvedValueOnce([
          [
            {
              column_name: 'id',
              data_type: 'bigint',
              is_nullable: 'NO',
              column_default: null
            }
          ]
        ])
        .mockResolvedValueOnce([
          [
            {
              index_name: 'PRIMARY',
              non_unique: 0,
              column_name: 'id'
            }
          ]
        ])
        .mockResolvedValueOnce([
          [
            {
              constraint_name: 'orders_user_id_fk',
              column_name: 'user_id',
              referenced_table_name: 'users',
              referenced_column_name: 'id'
            }
          ]
        ]),
      execute: vi.fn(),
      end: vi.fn().mockResolvedValue(undefined)
    };
    createConnectionMock.mockResolvedValue(connection);

    const client = new MysqlClient();
    const structure = await client.getTableStructure({ config: createConfig() }, 'app', 'orders');

    expect(structure.columns).toEqual([
      {
        name: 'id',
        dataType: 'bigint',
        nullable: false,
        defaultValue: undefined,
        comment: ''
      }
    ]);
    expect(structure.indexes).toEqual([
      {
        name: 'PRIMARY',
        columns: ['id'],
        unique: true,
        primary: true
      }
    ]);
    expect(structure.foreignKeys).toEqual([
      {
        name: 'orders_user_id_fk',
        columns: ['user_id'],
        referencedTable: 'users',
        referencedColumns: ['id']
      }
    ]);
    expect(structure.primaryKeyColumns).toEqual(['id']);
  });

  it('runs the table structure queries in parallel', async () => {
    let pending = 0;
    let maxPending = 0;
    const connection = {
      query: vi.fn().mockImplementation(() => {
        pending += 1;
        maxPending = Math.max(maxPending, pending);
        return new Promise((resolve) =>
          setTimeout(() => {
            pending -= 1;
            resolve([[], []]);
          }, 5)
        );
      }),
      execute: vi.fn(),
      end: vi.fn().mockResolvedValue(undefined)
    };
    createConnectionMock.mockResolvedValue(connection);

    const client = new MysqlClient();
    await client.getTableStructure({ config: createConfig() }, 'app', 'orders');

    expect(connection.query).toHaveBeenCalledTimes(5);
    expect(maxPending).toBe(5);
  });

  it('bulk-loads table structures with three grouped queries and uppercase-key tolerance', async () => {
    const connection = {
      query: vi
        .fn()
        .mockResolvedValueOnce([
          [
            { TABLE_NAME: 'orders', COLUMN_NAME: 'id', DATA_TYPE: 'bigint', IS_NULLABLE: 'NO', COLUMN_DEFAULT: null },
            { TABLE_NAME: 'users', COLUMN_NAME: 'id', DATA_TYPE: 'int', IS_NULLABLE: 'NO', COLUMN_DEFAULT: null },
            { TABLE_NAME: 'users', COLUMN_NAME: 'email', DATA_TYPE: 'varchar', IS_NULLABLE: 'YES', COLUMN_DEFAULT: "''" }
          ]
        ])
        .mockResolvedValueOnce([
          [
            { TABLE_NAME: 'users', INDEX_NAME: 'PRIMARY', NON_UNIQUE: 0, COLUMN_NAME: 'id' },
            { TABLE_NAME: 'users', INDEX_NAME: 'idx_email', NON_UNIQUE: 1, COLUMN_NAME: 'email' }
          ]
        ])
        .mockResolvedValueOnce([
          [
            {
              TABLE_NAME: 'orders',
              CONSTRAINT_NAME: 'orders_user_fk',
              COLUMN_NAME: 'user_id',
              REFERENCED_TABLE_NAME: 'users',
              REFERENCED_COLUMN_NAME: 'id'
            }
          ]
        ]),
      execute: vi.fn(),
      end: vi.fn().mockResolvedValue(undefined)
    };
    createConnectionMock.mockResolvedValue(connection);

    const client = new MysqlClient();
    const structures = await client.listTableStructures({ config: createConfig() }, 'app');

    expect(connection.query).toHaveBeenCalledTimes(3);
    for (const call of connection.query.mock.calls) {
      expect(String(call[0])).not.toContain('LIMIT');
      expect(call[1]).toEqual(['app']);
    }

    expect(Array.from(structures.keys()).sort()).toEqual(['orders', 'users']);
    const users = structures.get('users')!;
    expect(users.columns.map((c) => c.name)).toEqual(['id', 'email']);
    expect(users.indexes).toEqual([
      { name: 'PRIMARY', columns: ['id'], unique: true, primary: true },
      { name: 'idx_email', columns: ['email'], unique: false, primary: false }
    ]);
    expect(users.primaryKeyColumns).toEqual(['id']);

    const orders = structures.get('orders')!;
    expect(orders.indexes).toEqual([]);
    expect(orders.foreignKeys).toEqual([
      { name: 'orders_user_fk', columns: ['user_id'], referencedTable: 'users', referencedColumns: ['id'] }
    ]);
  });

  it('detects views via information_schema', async () => {
    const connection = {
      query: vi.fn().mockResolvedValueOnce([[{ table_type: 'VIEW' }]]),
      execute: vi.fn(),
      end: vi.fn().mockResolvedValue(undefined)
    };
    createConnectionMock.mockResolvedValue(connection);

    const client = new MysqlClient();
    await expect(client.isView({ config: createConfig() }, 'app', 'v_users')).resolves.toBe(true);
  });
});
