import { describe, expect, it } from 'vitest';
import { buildDeleteRowStatement } from '../../src/db/sqlDelete';

describe('buildDeleteRowStatement', () => {
  it('builds composite primary key delete for mysql', () => {
    const statement = buildDeleteRowStatement({
      driver: 'mysql',
      table: 'members',
      pk: { org_id: 1, user_id: 9 },
      allowedColumns: ['org_id', 'user_id', 'role']
    });
    expect(statement.sql).toBe('DELETE FROM `members` WHERE `org_id` = ? AND `user_id` = ?');
    expect(statement.params).toEqual([1, 9]);
  });

  it('builds postgresql delete', () => {
    const statement = buildDeleteRowStatement({
      driver: 'postgresql',
      table: 'users',
      pk: { id: 7 },
      allowedColumns: ['id', 'name']
    });
    expect(statement.sql).toBe('DELETE FROM "users" WHERE "id" = $1');
    expect(statement.params).toEqual([7]);
  });

  it('schema-qualifies postgresql deletes', () => {
    const statement = buildDeleteRowStatement({
      driver: 'postgresql',
      table: 'orders',
      schema: 'sales',
      pk: { id: 7 },
      allowedColumns: ['id']
    });
    expect(statement.sql).toBe('DELETE FROM "sales"."orders" WHERE "id" = $1');
  });

  it('rejects empty pk', () => {
    expect(() =>
      buildDeleteRowStatement({
        driver: 'postgresql',
        table: 'users',
        pk: {},
        allowedColumns: ['id']
      })
    ).toThrow('Primary key values are required');
  });
});
