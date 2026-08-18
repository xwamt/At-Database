import { describe, expect, it } from 'vitest';
import { parseTotalCount, rebuildSql } from '../../src/db/sqlPagination';

describe('rebuildSql', () => {
  it('binds the filter value and quotes identifiers for postgresql', () => {
    const { sql, params, countSql, countParams } = rebuildSql(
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

    // countSql should include WHERE filter but not ORDER BY or LIMIT/OFFSET
    expect(countSql).toContain('SELECT COUNT(*) AS total_count FROM');
    expect(countSql).toContain(`LOWER(CONCAT('', "name")) LIKE $1`);
    expect(countSql).not.toContain('LIMIT');
    expect(countSql).not.toContain('ORDER BY');
    expect(countParams).toEqual(['%ann%']);
  });

  it('uses question mark placeholders for mysql', () => {
    const { sql, params, countSql, countParams } = rebuildSql(
      'mysql',
      'SELECT id FROM t',
      { limit: 5, filter: { column: 'id', value: "o'brien" } },
      ['id']
    );

    expect(sql).toContain('LIKE ?');
    expect(params).toEqual(["%o'brien%"]);
    expect(countSql).toContain('SELECT COUNT(*) AS total_count');
    expect(countParams).toEqual(["%o'brien%"]);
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
    const { sql, params, countSql } = rebuildSql('postgresql', 'SELECT id FROM t', { limit: 5 }, ['id']);

    expect(sql).toContain('LIMIT 5 OFFSET 0');
    expect(params).toEqual([]);
    expect(countSql).toBe('SELECT COUNT(*) AS total_count FROM (SELECT * FROM (SELECT id FROM t) AS atdb_page) AS atdb_count');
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

  it('supports customWhere and customOrderBy clauses', () => {
    const { sql, params, countSql } = rebuildSql(
      'mysql',
      'SELECT id, name, status FROM users',
      {
        offset: 0,
        limit: 50,
        customWhere: "status = 'ACTIVE' AND age >= 18",
        customOrderBy: 'created_at DESC, id ASC'
      },
      ['id', 'name', 'status']
    );

    expect(sql).toBe(
      "SELECT * FROM (SELECT id, name, status FROM users) AS atdb_page WHERE status = 'ACTIVE' AND age >= 18 ORDER BY created_at DESC, id ASC LIMIT 50 OFFSET 0"
    );
    expect(params).toEqual([]);
    expect(countSql).toBe(
      "SELECT COUNT(*) AS total_count FROM (SELECT * FROM (SELECT id, name, status FROM users) AS atdb_page WHERE status = 'ACTIVE' AND age >= 18) AS atdb_count"
    );
  });

  it('strips leading WHERE and ORDER BY keywords from custom clauses', () => {
    const { sql } = rebuildSql(
      'mysql',
      'SELECT id FROM users',
      {
        limit: 25,
        customWhere: "WHERE id > 100",
        customOrderBy: 'ORDER BY id DESC'
      },
      ['id']
    );

    expect(sql).toContain('WHERE id > 100');
    expect(sql).toContain('ORDER BY id DESC');
    expect(sql).not.toContain('WHERE WHERE');
    expect(sql).not.toContain('ORDER BY ORDER BY');
  });
});

describe('parseTotalCount', () => {
  it('parses numbers, bigints and digit strings', () => {
    expect(parseTotalCount(256)).toBe(256);
    expect(parseTotalCount(BigInt(256))).toBe(256);
    expect(parseTotalCount('256')).toBe(256);
    expect(parseTotalCount(null)).toBeUndefined();
    expect(parseTotalCount(undefined)).toBeUndefined();
    expect(parseTotalCount('abc')).toBeUndefined();
  });
});
