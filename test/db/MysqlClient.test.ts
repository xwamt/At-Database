import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConnectionConfig } from '../../src/config/schema';
import { MysqlClient } from '../../src/db/MysqlClient';

const { createConnectionMock } = vi.hoisted(() => ({
  createConnectionMock: vi.fn()
}));

vi.mock('mysql2/promise', () => ({
  default: {
    createConnection: createConnectionMock
  }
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
  });

  it('applies query guard limit for SELECT statements', async () => {
    const connection = {
      query: vi
        .fn()
        .mockResolvedValueOnce([[{ total_count: 42 }]])
        .mockResolvedValueOnce([[{ id: 1 }], [{ name: 'id', columnType: 3 }]]),
      execute: vi.fn(),
      end: vi.fn().mockResolvedValue(undefined)
    };
    createConnectionMock.mockResolvedValue(connection);

    const client = new MysqlClient();
    const result = await client.executeQuery({ config: createConfig() }, 'SELECT * FROM users');

    expect(connection.query).toHaveBeenNthCalledWith(
      1,
      'SELECT COUNT(*) AS total_count FROM (SELECT * FROM users) AS atdb_count',
      []
    );
    expect(connection.query).toHaveBeenNthCalledWith(2, 'SELECT * FROM users LIMIT 1000', []);
    expect(result.columns).toEqual([{ name: 'id', dataType: '3' }]);
    expect(result.rows).toEqual([{ id: 1 }]);
    expect(result.rowCount).toBe(1);
    expect(result.totalCount).toBe(42);
    expect(result.truncated).toBe(false);
    expect(connection.end).toHaveBeenCalledTimes(1);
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

  it('lists tables when information_schema returns uppercase column names', async () => {
    const connection = {
      query: vi.fn().mockResolvedValueOnce([[{ TABLE_NAME: 'users' }, { TABLE_NAME: 'orders' }]]),
      execute: vi.fn(),
      end: vi.fn().mockResolvedValue(undefined)
    };
    createConnectionMock.mockResolvedValue(connection);

    const client = new MysqlClient();
    const tables = await client.listTables({ config: createConfig() }, 'app');

    expect(tables).toEqual(['users', 'orders']);
  });

  it('lists databases and table metadata', async () => {
    const connection = {
      query: vi
        .fn()
        .mockResolvedValueOnce([[{ Database: 'app' }, { Database: 'mysql' }]])
        .mockResolvedValueOnce([[{ table_name: 'users' }]])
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
    expect(tables).toEqual(['users']);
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
