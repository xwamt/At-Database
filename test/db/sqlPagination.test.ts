import { describe, expect, it } from 'vitest';
import { rebuildSql } from '../../src/db/sqlPagination';

describe('rebuildSql', () => {
  it('rebuilds SQL with pagination, sorting, and filter', () => {
    const sql = rebuildSql(
      'SELECT id, name FROM users',
      {
        offset: 20,
        limit: 10,
        sort: { column: 'name', dir: 'asc' },
        filter: { column: 'name', value: 'ann' }
      },
      ['id', 'name']
    );

    expect(sql).toContain('ORDER BY name ASC');
    expect(sql).toContain('LIMIT 10 OFFSET 20');
    expect(sql).toContain("LOWER(CONCAT('', name)) LIKE LOWER('%ann%')");
  });

  it('rejects unknown sort column', () => {
    expect(() =>
      rebuildSql(
        'SELECT a FROM t',
        { offset: 0, limit: 10, sort: { column: 'evil;--', dir: 'asc' } },
        ['a']
      )
    ).toThrow();
  });
});
