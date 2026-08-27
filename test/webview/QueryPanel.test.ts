import { describe, expect, it } from 'vitest';
import { buildSchemaColumnsQuery, groupSchemaColumns } from '../../src/webview/QueryPanel';

describe('buildSchemaColumnsQuery', () => {
  it('targets the public schema without params for postgresql', () => {
    const { sql, params } = buildSchemaColumnsQuery('postgresql', 'appdb');

    expect(sql).toBe(
      "SELECT table_name, column_name, data_type FROM information_schema.columns WHERE table_schema = 'public' ORDER BY table_name, ordinal_position"
    );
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
    const columns = groupSchemaColumns(
      ['users', 'orders'],
      [
        { table_name: 'users', column_name: 'id', data_type: 'integer' },
        { table_name: 'users', column_name: 'name', data_type: 'text' },
        { table_name: 'orders', column_name: 'id', data_type: 'integer' }
      ]
    );

    expect(columns).toEqual({
      users: [
        { name: 'id', dataType: 'integer' },
        { name: 'name', dataType: 'text' }
      ],
      orders: [{ name: 'id', dataType: 'integer' }]
    });
  });

  it('accepts the uppercase field names mysql information_schema returns', () => {
    const columns = groupSchemaColumns(
      ['users'],
      [{ TABLE_NAME: 'users', COLUMN_NAME: 'id', DATA_TYPE: 'int' }]
    );

    expect(columns).toEqual({ users: [{ name: 'id', dataType: 'int' }] });
  });

  it('keeps an empty entry for tables without column rows', () => {
    const columns = groupSchemaColumns(['empty_table'], []);

    expect(columns).toEqual({ empty_table: [] });
  });

  it('ignores column rows for tables outside the requested list', () => {
    const columns = groupSchemaColumns(
      ['users'],
      [
        { table_name: 'users', column_name: 'id', data_type: 'integer' },
        { table_name: 'other', column_name: 'x', data_type: 'text' }
      ]
    );

    expect(Object.keys(columns)).toEqual(['users']);
  });
});
