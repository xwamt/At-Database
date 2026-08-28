import { describe, expect, it } from 'vitest';
import { buildInsertRowStatement } from '../../src/db/sqlInsert';

describe('buildInsertRowStatement', () => {
  it('builds PostgreSQL insert with only provided columns', () => {
    const statement = buildInsertRowStatement({
      driver: 'postgresql',
      table: 'users',
      values: { name: 'Alice', email: null },
      allowedColumns: ['id', 'name', 'email']
    });
    expect(statement.sql).toBe('INSERT INTO "users" ("name", "email") VALUES ($1, $2)');
    expect(statement.params).toEqual(['Alice', null]);
  });

  it('builds MySQL insert', () => {
    const statement = buildInsertRowStatement({
      driver: 'mysql',
      table: 'users',
      values: { name: 'Bob' },
      allowedColumns: ['id', 'name']
    });
    expect(statement.sql).toBe('INSERT INTO `users` (`name`) VALUES (?)');
    expect(statement.params).toEqual(['Bob']);
  });

  it('schema-qualifies postgresql inserts', () => {
    const statement = buildInsertRowStatement({
      driver: 'postgresql',
      table: 'orders',
      schema: 'sales',
      values: { name: 'Alice' },
      allowedColumns: ['id', 'name']
    });
    expect(statement.sql).toBe('INSERT INTO "sales"."orders" ("name") VALUES ($1)');
  });

  it('rejects empty values', () => {
    expect(() =>
      buildInsertRowStatement({
        driver: 'postgresql',
        table: 'users',
        values: {},
        allowedColumns: ['id', 'name']
      })
    ).toThrow('No columns to insert');
  });
});
