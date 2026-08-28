import { describe, expect, it, vi } from 'vitest';
import {
  buildSchemaColumnsQuery,
  groupSchemaColumns,
  loadSchemaContext
} from '../../src/webview/QueryPanel';
import type { DbClient } from '../../src/db/DbClient';

describe('buildSchemaColumnsQuery', () => {
  it('covers all user schemas for postgresql with public ordered first', () => {
    const { sql, params } = buildSchemaColumnsQuery('postgresql', 'appdb');

    expect(sql).toContain('table_schema, table_name, column_name, data_type');
    expect(sql).toContain("table_schema NOT IN ('pg_catalog', 'information_schema')");
    expect(sql).toContain("ORDER BY (table_schema <> 'public'), table_schema, table_name");
    expect(params).toEqual([]);
  });

  it('binds the database name for mysql', () => {
    const { sql, params } = buildSchemaColumnsQuery('mysql', 'appdb');

    expect(sql).toBe(
      'SELECT table_name, column_name, data_type FROM information_schema.columns WHERE table_schema = ? ORDER BY table_name, ordinal_position'
    );
    expect(params).toEqual(['appdb']);
  });
});

describe('groupSchemaColumns', () => {
  it('groups flat rows by table preserving order', () => {
    const { tables, columns } = groupSchemaColumns([
      { table_name: 'users', column_name: 'id', data_type: 'integer' },
      { table_name: 'users', column_name: 'name', data_type: 'text' },
      { table_name: 'orders', column_name: 'id', data_type: 'integer' }
    ]);

    expect(tables).toEqual(['users', 'orders']);
    expect(columns).toEqual({
      users: [
        { name: 'id', dataType: 'integer' },
        { name: 'name', dataType: 'text' }
      ],
      orders: [{ name: 'id', dataType: 'integer' }]
    });
  });

  it('keys non-public tables as schema.table and public tables as bare names', () => {
    const { tables, columns } = groupSchemaColumns([
      { table_schema: 'public', table_name: 'users', column_name: 'id', data_type: 'integer' },
      { table_schema: 'sales', table_name: 'orders', column_name: 'total', data_type: 'numeric' },
      { table_schema: 'sales', table_name: 'orders', column_name: 'id', data_type: 'integer' }
    ]);

    expect(tables).toEqual(['users', 'sales.orders']);
    expect(columns['sales.orders']).toEqual([
      { name: 'total', dataType: 'numeric' },
      { name: 'id', dataType: 'integer' }
    ]);
    expect(columns['users']).toEqual([{ name: 'id', dataType: 'integer' }]);
  });

  it('keeps same-named tables in different schemas as independent labels', () => {
    const { tables } = groupSchemaColumns([
      { table_schema: 'public', table_name: 'users', column_name: 'id', data_type: 'integer' },
      { table_schema: 'sales', table_name: 'users', column_name: 'id', data_type: 'integer' }
    ]);

    expect(tables).toEqual(['users', 'sales.users']);
  });

  it('accepts the uppercase field names mysql information_schema returns', () => {
    const { tables, columns } = groupSchemaColumns([
      { TABLE_NAME: 'users', COLUMN_NAME: 'id', DATA_TYPE: 'int' }
    ]);

    expect(tables).toEqual(['users']);
    expect(columns).toEqual({ users: [{ name: 'id', dataType: 'int' }] });
  });

  it('skips rows without table or column names', () => {
    const { tables } = groupSchemaColumns([
      { table_name: '', column_name: 'id', data_type: 'int' },
      { table_name: 'users', column_name: '', data_type: 'int' }
    ]);

    expect(tables).toEqual([]);
  });
});

describe('loadSchemaContext', () => {
  it('runs the batch columns query once and derives schema-qualified labels', async () => {
    const executeQuery = vi.fn().mockResolvedValue({
      columns: [],
      rows: [
        { table_schema: 'public', table_name: 'users', column_name: 'id', data_type: 'integer' },
        { table_schema: 'sales', table_name: 'orders', column_name: 'id', data_type: 'integer' }
      ]
    });
    const client = { executeQuery } as unknown as DbClient;

    const context = await loadSchemaContext(client, {} as never, 'postgresql', 'appdb');

    expect(executeQuery).toHaveBeenCalledTimes(1);
    expect(context.tables).toEqual(['users', 'sales.orders']);
    expect(context.columns['sales.orders']).toEqual([{ name: 'id', dataType: 'integer' }]);
  });

  it('returns an empty context without a database', async () => {
    const executeQuery = vi.fn();
    const client = { executeQuery } as unknown as DbClient;

    const context = await loadSchemaContext(client, {} as never, 'postgresql', undefined);

    expect(executeQuery).not.toHaveBeenCalled();
    expect(context).toEqual({ tables: [], columns: {} });
  });
});
