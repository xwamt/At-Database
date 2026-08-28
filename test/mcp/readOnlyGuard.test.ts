import { describe, expect, it } from 'vitest';
import { isReadOnlyStatement } from '../../src/mcp/readOnlyGuard';

describe('isReadOnlyStatement', () => {
  it('accepts SELECT / WITH / EXPLAIN / SHOW prefixes case-insensitively', () => {
    expect(isReadOnlyStatement('SELECT 1')).toBe(true);
    expect(isReadOnlyStatement('select * from users')).toBe(true);
    expect(isReadOnlyStatement('WITH cte AS (SELECT 1) SELECT * FROM cte')).toBe(true);
    expect(isReadOnlyStatement('EXPLAIN SELECT 1')).toBe(true);
    expect(isReadOnlyStatement('SHOW TABLES')).toBe(true);
  });

  it('rejects write and DDL statements', () => {
    expect(isReadOnlyStatement('INSERT INTO users VALUES (1)')).toBe(false);
    expect(isReadOnlyStatement('UPDATE users SET name = 1')).toBe(false);
    expect(isReadOnlyStatement('DELETE FROM users')).toBe(false);
    expect(isReadOnlyStatement('DROP TABLE users')).toBe(false);
    expect(isReadOnlyStatement('TRUNCATE users')).toBe(false);
    expect(isReadOnlyStatement('CREATE TABLE t (id int)')).toBe(false);
  });

  it('skips leading whitespace and comments before the first keyword', () => {
    expect(isReadOnlyStatement('  \n\tSELECT 1')).toBe(true);
    expect(isReadOnlyStatement('-- a comment\nSELECT 1')).toBe(true);
    expect(isReadOnlyStatement('/* block\ncomment */ SELECT 1')).toBe(true);
    expect(isReadOnlyStatement('-- looks safe\nDELETE FROM users')).toBe(false);
    expect(isReadOnlyStatement('/* SELECT */ DROP TABLE users')).toBe(false);
  });

  it('does not treat prefixes inside identifiers as read-only', () => {
    expect(isReadOnlyStatement('SELECTED_ROWS()')).toBe(false);
    expect(isReadOnlyStatement('showcase_table_update()')).toBe(false);
  });

  it('rejects empty statements', () => {
    expect(isReadOnlyStatement('')).toBe(false);
    expect(isReadOnlyStatement('   ')).toBe(false);
  });
});
