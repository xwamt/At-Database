// Integration tests requiring local PostgreSQL: test/db/PgClient.integration.test.ts (manual)

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Client, Pool } from 'pg';
import type { ConnectionConfig } from '../../src/config/schema';
import { MysqlClient } from '../../src/db/MysqlClient';
import { PgClient } from '../../src/db/PgClient';
import { ensureSelectLimit } from '../../src/db/queryGuard';

const { clientMock, ClientCtor } = vi.hoisted(() => {
  const clientMock = {
    connect: vi.fn().mockResolvedValue(undefined),
    query: vi.fn(),
    end: vi.fn().mockResolvedValue(undefined)
  };
  return { clientMock, ClientCtor: vi.fn(() => clientMock) };
});
vi.mock('pg', () => ({ Client: ClientCtor }));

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

describe('PgClient schema-aware metadata', () => {
  beforeEach(() => {
    clientMock.connect.mockClear();
    clientMock.query.mockReset();
    clientMock.end.mockClear();
    ClientCtor.mockClear();
  });

  function options() {
    return { config: createConfig() };
  }

  it('lists schemas via pg_namespace with public pinned first', async () => {
    clientMock.query.mockResolvedValue({
      rows: [{ schema_name: 'public' }, { schema_name: 'sales' }]
    });
    const client = new PgClient();

    const schemas = await client.listSchemas(options(), 'app');

    expect(schemas).toEqual(['public', 'sales']);
    const sql = String(clientMock.query.mock.calls[0]?.[0]);
    expect(sql).toContain('pg_namespace');
    expect(sql).toContain('pg_toast');
  });

  it('lists tables and views for the requested schema, defaulting to public', async () => {
    clientMock.query.mockResolvedValue({
      rows: [
        { table_name: 'users', table_type: 'BASE TABLE' },
        { table_name: 'v_users', table_type: 'VIEW' }
      ]
    });
    const client = new PgClient();

    const relations = await client.listTables(options(), 'app');
    expect(relations).toEqual([
      { name: 'users', type: 'table' },
      { name: 'v_users', type: 'view' }
    ]);
    expect(clientMock.query).toHaveBeenCalledWith(
      expect.stringContaining("IN ('BASE TABLE', 'VIEW')"),
      ['public']
    );

    await client.listTables(options(), 'app', 'sales');
    expect(clientMock.query).toHaveBeenLastCalledWith(expect.any(String), ['sales']);
  });

  it('passes the schema to listColumns', async () => {
    clientMock.query.mockResolvedValue({
      rows: [{ column_name: 'id', data_type: 'bigint' }]
    });
    const client = new PgClient();

    const columns = await client.listColumns(options(), 'app', 'users', 'sales');

    expect(columns).toEqual([{ name: 'id', dataType: 'bigint' }]);
    expect(clientMock.query).toHaveBeenCalledWith(expect.any(String), ['users', 'sales']);
  });

  it('queries all five structure queries with the schema and maps the enriched metadata', async () => {
    clientMock.query.mockImplementation((sql: string) => {
      // pg_table_size first: the details SQL contains `pg_indexes_size`,
      // which would otherwise match the pg_index branch below.
      if (sql.includes('pg_table_size')) {
        return Promise.resolve({
          rows: [
            { table_rows: '1234', data_length: '8192', index_length: '16384', table_comment: '订单' }
          ]
        });
      }
      if (sql.includes('information_schema.columns')) {
        return Promise.resolve({
          rows: [
            {
              column_name: 'note',
              data_type: 'character varying',
              formatted_type: 'character varying(255)',
              column_comment: '备注',
              is_nullable: 'YES',
              column_default: null
            }
          ]
        });
      }
      if (sql.includes('pg_index')) {
        return Promise.resolve({
          rows: [
            { index_name: 'users_pkey', is_unique: true, is_primary: true, column_names: ['id'] }
          ]
        });
      }
      if (sql.includes('FOREIGN KEY')) {
        return Promise.resolve({
          rows: [
            {
              name: 'fk_org',
              columns: ['org_id'],
              referenced_table: 'orgs',
              referenced_schema: 'public',
              referenced_columns: ['id']
            }
          ]
        });
      }
      if (sql.includes('PRIMARY KEY')) {
        return Promise.resolve({ rows: [{ column_name: 'id' }] });
      }
      return Promise.resolve({ rows: [] });
    });
    const client = new PgClient();

    const structure = await client.getTableStructure(options(), 'app', 'users', 'sales');

    expect(clientMock.query).toHaveBeenCalledTimes(5);
    for (const call of clientMock.query.mock.calls) {
      const params = call[1] as unknown[];
      expect(params).toEqual(['users', 'sales']);
    }

    expect(structure.columns[0]).toMatchObject({
      name: 'note',
      dataType: 'character varying',
      formattedType: 'character varying(255)',
      comment: '备注',
      nullable: true
    });
    expect(structure.foreignKeys[0]?.referencedSchema).toBe('public');
    expect(structure.primaryKeyColumns).toEqual(['id']);
    expect(structure.tableDetails).toEqual({
      tableRows: 1234,
      dataLength: 8192,
      indexLength: 16384,
      comment: '订单'
    });
    expect(structure.ddl).toContain('CREATE TABLE "sales"."users"');
    expect(structure.ddl).toContain('"note" character varying(255)');
  });

  it('maps reltuples -1 (never analyzed) to an undefined row estimate', async () => {
    clientMock.query.mockImplementation((sql: string) => {
      if (sql.includes('pg_table_size')) {
        return Promise.resolve({
          rows: [{ table_rows: '-1', data_length: '10', index_length: '20', table_comment: null }]
        });
      }
      return Promise.resolve({ rows: [] });
    });
    const client = new PgClient();

    const structure = await client.getTableStructure(options(), 'app', 'users');

    expect(structure.tableDetails?.tableRows).toBeUndefined();
    expect(structure.tableDetails?.dataLength).toBe(10);
  });

  it('tolerates a failing tableDetails query without failing the structure fetch', async () => {
    clientMock.query.mockImplementation((sql: string) => {
      if (sql.includes('pg_table_size')) {
        return Promise.reject(new Error('permission denied'));
      }
      return Promise.resolve({ rows: [] });
    });
    const client = new PgClient();

    const structure = await client.getTableStructure(options(), 'app', 'users');

    expect(structure.tableDetails).toBeUndefined();
    expect(structure.columns).toEqual([]);
  });

  it('bulk-loads table structures with four unguarded queries and groups the rows', async () => {
    clientMock.query.mockImplementation((sql: string) => {
      if (sql.includes('information_schema.columns')) {
        return Promise.resolve({
          rows: [
            {
              table_name: 'orders',
              column_name: 'id',
              data_type: 'bigint',
              formatted_type: 'bigint',
              is_nullable: 'NO',
              column_default: null
            },
            {
              table_name: 'users',
              column_name: 'id',
              data_type: 'integer',
              formatted_type: 'integer',
              is_nullable: 'NO',
              column_default: null
            },
            {
              table_name: 'users',
              column_name: 'email',
              data_type: 'character varying',
              formatted_type: 'character varying(255)',
              is_nullable: 'NO',
              column_default: null
            }
          ]
        });
      }
      if (sql.includes('pg_index')) {
        return Promise.resolve({
          rows: [
            {
              table_name: 'users',
              index_name: 'users_pkey',
              is_unique: true,
              is_primary: true,
              column_names: ['id']
            },
            {
              table_name: 'users',
              index_name: 'idx_email',
              is_unique: true,
              is_primary: false,
              column_names: ['email']
            }
          ]
        });
      }
      if (sql.includes('FOREIGN KEY')) {
        return Promise.resolve({
          rows: [
            {
              table_name: 'orders',
              name: 'orders_user_fk',
              columns: ['user_id'],
              referenced_table: 'users',
              referenced_schema: 'sales',
              referenced_columns: ['id']
            }
          ]
        });
      }
      if (sql.includes('PRIMARY KEY')) {
        return Promise.resolve({ rows: [{ table_name: 'users', column_name: 'id' }] });
      }
      return Promise.resolve({ rows: [] });
    });
    const client = new PgClient();

    const structures = await client.listTableStructures(options(), 'app', 'sales');

    expect(clientMock.query).toHaveBeenCalledTimes(4);
    for (const call of clientMock.query.mock.calls) {
      expect(String(call[0])).not.toContain('LIMIT');
      expect(call[1]).toEqual(['sales']);
    }

    expect(Array.from(structures.keys()).sort()).toEqual(['orders', 'users']);
    const users = structures.get('users')!;
    expect(users.columns).toHaveLength(2);
    expect(users.columns[1]?.formattedType).toBe('character varying(255)');
    expect(users.indexes.map((idx) => idx.name)).toEqual(['users_pkey', 'idx_email']);
    expect(users.primaryKeyColumns).toEqual(['id']);
    expect(users.foreignKeys).toEqual([]);

    // A table present only in the columns result gets empty index/FK/PK sets.
    const orders = structures.get('orders')!;
    expect(orders.indexes).toEqual([]);
    expect(orders.foreignKeys[0]).toMatchObject({
      name: 'orders_user_fk',
      referencedSchema: 'sales'
    });
    expect(orders.primaryKeyColumns).toEqual([]);
    expect(orders.ddl).toBeUndefined();
    expect(orders.tableDetails).toBeUndefined();
  });

  it('MysqlClient.listSchemas returns the database without touching the driver', async () => {
    const client = new MysqlClient();
    const schemas = await client.listSchemas({ config: createConfig() }, 'app');
    expect(schemas).toEqual(['app']);
  });
});
