import { describe, expect, it } from 'vitest';
import { buildGridCommitStatements } from '../../src/db/buildGridCommitStatements';

describe('buildGridCommitStatements', () => {
  it('builds statements for update, insert, and delete changes', () => {
    const statements = buildGridCommitStatements({
      driver: 'postgresql',
      table: 'users',
      allowedColumns: ['id', 'name', 'email'],
      changes: [
        { type: 'update', rowIndex: 0, pk: { id: 1 }, values: { name: 'Alice', email: null } },
        { type: 'insert', rowIndex: 1, values: { name: 'Bob' } },
        { type: 'delete', rowIndex: 2, pk: { id: 9 } }
      ]
    });

    expect(statements).toHaveLength(4);
    expect(statements[0]).toEqual({
      sql: 'UPDATE "users" SET "name" = $1 WHERE "id" = $2',
      params: ['Alice', 1]
    });
    expect(statements[1]).toEqual({
      sql: 'UPDATE "users" SET "email" = $1 WHERE "id" = $2',
      params: [null, 1]
    });
    expect(statements[2]).toEqual({
      sql: 'INSERT INTO "users" ("name") VALUES ($1)',
      params: ['Bob']
    });
    expect(statements[3]).toEqual({
      sql: 'DELETE FROM "users" WHERE "id" = $1',
      params: [9]
    });
  });

  it('schema-qualifies statements for postgresql', () => {
    const statements = buildGridCommitStatements({
      driver: 'postgresql',
      table: 'orders',
      schema: 'sales',
      allowedColumns: ['id', 'name'],
      changes: [{ type: 'delete', rowIndex: 0, pk: { id: 4 } }]
    });

    expect(statements[0]?.sql).toBe('DELETE FROM "sales"."orders" WHERE "id" = $1');
  });
});
