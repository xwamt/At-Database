import { describe, expect, it } from 'vitest';
import { rebuildSql } from '../../src/db/sqlPagination';

describe('rebuildSql', () => {
  it('binds the filter value and quotes identifiers for postgresql', () => {
    const { sql, params } = rebuildSql(
      'postgresql',
      'SELECT id, name FROM users',
      {
        offset: 20,
        limit: 10,
        sort: { column: 'name', dir: 'asc' },
        filter: { column: 'name', value: 'Ann' }
      },
      ['id', 'name']
    );

    expect(sql).toContain('ORDER BY "name" ASC');
    expect(sql).toContain('LIMIT 10 OFFSET 20');
    expect(sql).toContain(`LOWER(CONCAT('', "name")) LIKE $1`);
    expect(sql).not.toContain('Ann');
    expect(params).toEqual(['%ann%']);
  });

  it('uses question mark placeholders for mysql', () => {
    const { sql, params } = rebuildSql(
      'mysql',
      'SELECT id FROM t',
      { limit: 5, filter: { column: 'id', value: "o'brien" } },
      ['id']
    );

    expect(sql).toContain('LIKE ?');
    expect(params).toEqual(["%o'brien%"]);
  });

  it('never lets a trailing backslash reach the statement text', () => {
    const { sql, params } = rebuildSql(
      'mysql',
      'SELECT id FROM t',
      { limit: 5, filter: { column: 'id', value: "a\\'" } },
      ['id']
    );

    expect(sql).not.toContain('\\');
    expect(params).toEqual(["%a\\'%"]);
  });

  it('emits no parameters when there is no filter', () => {
    const { sql, params } = rebuildSql('postgresql', 'SELECT id FROM t', { limit: 5 }, ['id']);

    expect(sql).toContain('LIMIT 5 OFFSET 0');
    expect(params).toEqual([]);
  });

  it('rejects an unknown sort column', () => {
    expect(() =>
      rebuildSql(
        'postgresql',
        'SELECT a FROM t',
        { offset: 0, limit: 10, sort: { column: 'evil;--', dir: 'asc' } },
        ['a']
      )
    ).toThrow();
  });
});
