import { describe, expect, it } from 'vitest';
import { ensureSelectLimit } from '../../src/db/queryGuard';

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
