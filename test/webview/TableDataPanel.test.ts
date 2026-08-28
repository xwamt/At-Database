import { describe, expect, it } from 'vitest';
import { buildCountCacheKey, buildProjectedSelect } from '../../src/webview/TableDataPanel';

describe('buildProjectedSelect', () => {
  it('falls back to SELECT * when no binary columns exist', () => {
    const sql = buildProjectedSelect('postgresql', 'users', [
      { name: 'id', dataType: 'integer' },
      { name: 'name', dataType: 'text' }
    ]);

    expect(sql).toBe('SELECT * FROM "users"');
  });

  it('falls back to SELECT * when column metadata is unknown', () => {
    expect(buildProjectedSelect('mysql', 'users', [])).toBe('SELECT * FROM `users`');
  });

  it('replaces bytea columns with octet_length on postgresql', () => {
    const sql = buildProjectedSelect('postgresql', 'files', [
      { name: 'id', dataType: 'integer' },
      { name: 'payload', dataType: 'bytea' }
    ]);

    expect(sql).toBe('SELECT "id", octet_length("payload") AS "payload" FROM "files"');
  });

  it('replaces blob columns with LENGTH on mysql', () => {
    const sql = buildProjectedSelect('mysql', 'files', [
      { name: 'id', dataType: 'int' },
      { name: 'payload', dataType: 'longblob' },
      { name: 'thumb', dataType: 'varbinary(255)' }
    ]);

    expect(sql).toBe(
      'SELECT `id`, LENGTH(`payload`) AS `payload`, LENGTH(`thumb`) AS `thumb` FROM `files`'
    );
  });

  it('schema-qualifies postgresql projections', () => {
    const sql = buildProjectedSelect(
      'postgresql',
      'files',
      [
        { name: 'id', dataType: 'integer' },
        { name: 'payload', dataType: 'bytea' }
      ],
      'sales'
    );

    expect(sql).toBe(
      'SELECT "id", octet_length("payload") AS "payload" FROM "sales"."files"'
    );
  });
});

describe('buildCountCacheKey', () => {
  it('is stable across sort/offset/limit changes', () => {
    const first = buildCountCacheKey({ limit: 50, offset: 0 });
    const second = buildCountCacheKey({
      limit: 100,
      offset: 200,
      sort: { column: 'id', dir: 'desc' }
    });

    expect(first).toBe(second);
  });

  it('changes when the filter changes', () => {
    const unfiltered = buildCountCacheKey({ limit: 50 });
    const filtered = buildCountCacheKey({
      limit: 50,
      filter: { column: 'name', value: 'ann' }
    });
    const otherValue = buildCountCacheKey({
      limit: 50,
      filter: { column: 'name', value: 'bob' }
    });

    expect(filtered).not.toBe(unfiltered);
    expect(filtered).not.toBe(otherValue);
  });

  it('changes when customWhere changes and ignores blank customWhere', () => {
    const base = buildCountCacheKey({ limit: 50 });
    const blankWhere = buildCountCacheKey({ limit: 50, customWhere: '   ' });
    const withWhere = buildCountCacheKey({ limit: 50, customWhere: 'id > 10' });

    expect(blankWhere).toBe(base);
    expect(withWhere).not.toBe(base);
  });
});
