import { describe, expect, it } from 'vitest';
import { ensureSelectLimit, ensureStatementLimit } from '../../src/db/queryGuard';

describe('ensureSelectLimit', () => {
  it('wraps a SELECT without LIMIT in a limited subquery', () => {
    expect(ensureSelectLimit('SELECT * FROM users')).toBe(
      'SELECT * FROM (SELECT * FROM users) AS atdb_limited LIMIT 1000'
    );
  });

  it('keeps the user LIMIT inside while enforcing the default cap outside', () => {
    const wrapped = ensureSelectLimit('SELECT * FROM users LIMIT 10');
    expect(wrapped).toBe(
      'SELECT * FROM (SELECT * FROM users LIMIT 10) AS atdb_limited LIMIT 1000'
    );
  });

  it('wraps WITH (CTE) statements so the cap applies to the outer query', () => {
    const sql = 'WITH recent AS (SELECT * FROM orders) SELECT * FROM recent';
    expect(ensureSelectLimit(sql)).toBe(
      `SELECT * FROM (${sql}) AS atdb_limited LIMIT 1000`
    );
  });

  it('is not fooled by a LIMIT that only applies to an inner subquery', () => {
    const sql = 'SELECT * FROM (SELECT id FROM t LIMIT 5) AS inner_q';
    expect(ensureSelectLimit(sql)).toBe(
      `SELECT * FROM (${sql}) AS atdb_limited LIMIT 1000`
    );
  });

  it('does not wrap already guarded statements twice', () => {
    const once = ensureSelectLimit('SELECT * FROM users');
    expect(ensureSelectLimit(once)).toBe(once);
  });

  it('leaves INSERT statements untouched', () => {
    expect(ensureSelectLimit("INSERT INTO users (name) VALUES ('a')")).toBe(
      "INSERT INTO users (name) VALUES ('a')"
    );
  });

  it('leaves UPDATE/DELETE/DDL statements untouched', () => {
    expect(ensureSelectLimit('UPDATE users SET name = 1')).toBe('UPDATE users SET name = 1');
    expect(ensureSelectLimit('DELETE FROM users')).toBe('DELETE FROM users');
    expect(ensureSelectLimit('CREATE TABLE t (id int)')).toBe('CREATE TABLE t (id int)');
  });

  it('strips trailing semicolons before wrapping', () => {
    expect(ensureSelectLimit('SELECT 1;')).toBe(
      'SELECT * FROM (SELECT 1) AS atdb_limited LIMIT 1000'
    );
  });

  it('honours a custom limit', () => {
    expect(ensureSelectLimit('SELECT 1', 25)).toBe(
      'SELECT * FROM (SELECT 1) AS atdb_limited LIMIT 25'
    );
  });
});

describe('ensureSelectLimit with dialect (statement-wise guarding)', () => {
  it('wraps a single SELECT exactly like the legacy path', () => {
    expect(ensureSelectLimit('SELECT * FROM users', 'postgresql')).toBe(
      'SELECT * FROM (SELECT * FROM users) AS atdb_limited LIMIT 1000'
    );
  });

  it('guards each statement of a multi-statement script individually', () => {
    const guarded = ensureSelectLimit('SELECT 1; UPDATE t SET a=1; SELECT 2', 'postgresql');
    expect(guarded).toBe(
      [
        'SELECT * FROM (SELECT 1) AS atdb_limited LIMIT 1000',
        'UPDATE t SET a=1',
        'SELECT * FROM (SELECT 2) AS atdb_limited LIMIT 1000'
      ].join(';\n')
    );
    // The whole script must never be wrapped into a single subquery.
    expect(guarded.startsWith('SELECT * FROM (SELECT 1; ')).toBe(false);
  });

  it('does not split on semicolons inside strings', () => {
    expect(ensureSelectLimit("SELECT ';'", 'postgresql')).toBe(
      "SELECT * FROM (SELECT ';') AS atdb_limited LIMIT 1000"
    );
  });

  it('respects mysql backslash escapes when splitting', () => {
    expect(ensureSelectLimit("SELECT 'a\\';b'", 'mysql')).toBe(
      "SELECT * FROM (SELECT 'a\\';b') AS atdb_limited LIMIT 1000"
    );
  });

  it('is idempotent per statement', () => {
    const once = ensureSelectLimit('SELECT 1; SELECT 2', 'mysql');
    expect(ensureSelectLimit(once, 'mysql')).toBe(once);
  });

  it('honours a custom limit with dialect', () => {
    expect(ensureSelectLimit('SELECT 1', 'mysql', 25)).toBe(
      'SELECT * FROM (SELECT 1) AS atdb_limited LIMIT 25'
    );
  });

  it('returns empty input trimmed', () => {
    expect(ensureSelectLimit('  ;; ', 'postgresql')).toBe('');
  });
});

describe('ensureStatementLimit', () => {
  it('wraps SELECT and WITH ... SELECT statements', () => {
    expect(ensureStatementLimit('SELECT 1', 'postgresql')).toBe(
      'SELECT * FROM (SELECT 1) AS atdb_limited LIMIT 1000'
    );
    expect(ensureStatementLimit('WITH t AS (SELECT 1) SELECT * FROM t', 'postgresql')).toBe(
      'SELECT * FROM (WITH t AS (SELECT 1) SELECT * FROM t) AS atdb_limited LIMIT 1000'
    );
  });

  it('leaves writable CTEs untouched (WITH ... INSERT/UPDATE/DELETE)', () => {
    const insertCte = 'WITH x AS (SELECT 1) INSERT INTO t SELECT * FROM x';
    const updateCte = 'WITH x AS (SELECT 1) UPDATE t SET a = 1';
    const deleteCte = 'WITH x AS (SELECT 1) DELETE FROM t';
    expect(ensureStatementLimit(insertCte, 'postgresql')).toBe(insertCte);
    expect(ensureStatementLimit(updateCte, 'postgresql')).toBe(updateCte);
    expect(ensureStatementLimit(deleteCte, 'postgresql')).toBe(deleteCte);
  });

  it('leaves EXPLAIN / DDL / DML statements untouched', () => {
    expect(ensureStatementLimit('EXPLAIN SELECT 1', 'postgresql')).toBe('EXPLAIN SELECT 1');
    expect(ensureStatementLimit('CREATE TABLE t (id int)', 'mysql')).toBe('CREATE TABLE t (id int)');
    expect(ensureStatementLimit('UPDATE t SET a = 1', 'mysql')).toBe('UPDATE t SET a = 1');
  });

  it('is idempotent', () => {
    const once = ensureStatementLimit('SELECT 1', 'mysql');
    expect(ensureStatementLimit(once, 'mysql')).toBe(once);
  });

  it('is not fooled by keywords inside strings or comments', () => {
    // "insert" only appears inside a string; the CTE body is a SELECT.
    const sql = "WITH t AS (SELECT 'insert') SELECT * FROM t /* update */";
    expect(ensureStatementLimit(sql, 'postgresql')).toBe(
      `SELECT * FROM (${sql}) AS atdb_limited LIMIT 1000`
    );
  });

  it('terminates a trailing line comment before closing the wrapper', () => {
    const sql = 'SELECT 1 -- tail comment';
    expect(ensureStatementLimit(sql, 'postgresql')).toBe(
      `SELECT * FROM (${sql}\n) AS atdb_limited LIMIT 1000`
    );
  });
});
