import { describe, expect, it } from 'vitest';
import { buildUpdateCellStatement } from '../../src/db/sqlUpdate';

describe('buildUpdateCellStatement', () => {
  it('builds parameterized PostgreSQL update SQL', () => {
    const statement = buildUpdateCellStatement({
      driver: 'postgresql',
      table: 'users',
      column: 'name',
      value: 'Alice',
      pk: { id: 7 },
      allowedColumns: ['id', 'name']
    });

    expect(statement.sql).toBe('UPDATE "users" SET "name" = $1 WHERE "id" = $2');
    expect(statement.params).toEqual(['Alice', 7]);
  });

  it('builds parameterized MySQL update SQL', () => {
    const statement = buildUpdateCellStatement({
      driver: 'mysql',
      table: 'users',
      column: 'name',
      value: 'Alice',
      pk: { id: 7 },
      allowedColumns: ['id', 'name']
    });

    expect(statement.sql).toBe('UPDATE `users` SET `name` = ? WHERE `id` = ?');
    expect(statement.params).toEqual(['Alice', 7]);
  });

  it('rejects non-whitelisted column', () => {
    expect(() =>
      buildUpdateCellStatement({
        driver: 'postgresql',
        table: 'users',
        column: 'name',
        value: 'Alice',
        pk: { id: 1 },
        allowedColumns: ['id']
      })
    ).toThrow('Invalid update column: name');
  });

  it('rejects invalid primary key payload', () => {
    expect(() =>
      buildUpdateCellStatement({
        driver: 'postgresql',
        table: 'users',
        column: 'name',
        value: 'Alice',
        pk: {},
        allowedColumns: ['id', 'name']
      })
    ).toThrow('Primary key values are required');
  });
});
