import { describe, expect, it } from 'vitest';
import {
  hasTopLevelKeyword,
  maskSqlStringsAndComments,
  resolveCteBodyKeyword,
  splitSqlStatements
} from '../../src/db/splitSqlStatements';

describe('splitSqlStatements', () => {
  it('splits two statements separated by a semicolon', () => {
    const slices = splitSqlStatements('SELECT 1; SELECT 2', 'postgresql');
    expect(slices.map((s) => s.text)).toEqual(['SELECT 1', 'SELECT 2']);
  });

  it('allows the final statement to omit its semicolon', () => {
    const slices = splitSqlStatements('SELECT 1;', 'mysql');
    expect(slices.map((s) => s.text)).toEqual(['SELECT 1']);
  });

  it('drops empty slices produced by consecutive semicolons and whitespace', () => {
    const slices = splitSqlStatements(';;  ;SELECT 1; ;', 'postgresql');
    expect(slices.map((s) => s.text)).toEqual(['SELECT 1']);
  });

  it('keeps slice offsets consistent with the original input', () => {
    const sql = '  SELECT 1 ;\n SELECT 2 ';
    const slices = splitSqlStatements(sql, 'postgresql');
    for (const slice of slices) {
      expect(sql.slice(slice.start, slice.end)).toBe(slice.text);
    }
    expect(slices).toHaveLength(2);
  });

  it('does not split on semicolons inside single-quoted strings', () => {
    const slices = splitSqlStatements("SELECT ';' ; SELECT 1", 'postgresql');
    expect(slices).toHaveLength(2);
    expect(slices[0]!.text).toBe("SELECT ';'");
    expect(slices[1]!.text).toBe('SELECT 1');
  });

  it("treats '' as an escaped quote in both dialects", () => {
    const slices = splitSqlStatements("SELECT 'It''s; fine'; SELECT 2", 'postgresql');
    expect(slices).toHaveLength(2);
    expect(slices[0]!.text).toBe("SELECT 'It''s; fine'");
  });

  it("honours backslash escapes inside strings for mysql", () => {
    // \' escapes the quote in MySQL, so the ; stays inside one string.
    const slices = splitSqlStatements("SELECT 'a\\';b'", 'mysql');
    expect(slices).toHaveLength(1);
    expect(slices[0]!.text).toBe("SELECT 'a\\';b'");
  });

  it('does not treat backslash as an escape for postgresql', () => {
    // In PostgreSQL the string ends at \', so the ; is a real separator.
    const slices = splitSqlStatements("SELECT 'a\\';b'", 'postgresql');
    expect(slices).toHaveLength(2);
    expect(slices[0]!.text).toBe("SELECT 'a\\'");
    expect(slices[1]!.text).toBe("b'");
  });

  it('ignores semicolons inside line comments', () => {
    const slices = splitSqlStatements('-- drop;\nSELECT 1', 'postgresql');
    expect(slices).toHaveLength(1);
    expect(slices[0]!.text).toContain('SELECT 1');
  });

  it('ignores semicolons inside block comments', () => {
    const slices = splitSqlStatements('/* ; */ SELECT 1', 'postgresql');
    expect(slices).toHaveLength(1);
    expect(slices[0]!.text).toBe('/* ; */ SELECT 1');
  });

  it('supports mysql # line comments', () => {
    const slices = splitSqlStatements('# ;\nSELECT 1', 'mysql');
    expect(slices).toHaveLength(1);
    expect(slices[0]!.text).toContain('SELECT 1');
  });

  it('drops slices that only contain comments', () => {
    const slices = splitSqlStatements('SELECT 1; -- trailing comment', 'postgresql');
    expect(slices.map((s) => s.text)).toEqual(['SELECT 1']);
  });

  it('keeps semicolons inside dollar-quoted bodies (postgresql)', () => {
    const fn = 'CREATE FUNCTION f() RETURNS void AS $$ BEGIN PERFORM 1; END $$ LANGUAGE plpgsql';
    const slices = splitSqlStatements(`${fn}; SELECT 1`, 'postgresql');
    expect(slices).toHaveLength(2);
    expect(slices[0]!.text).toBe(fn);
    expect(slices[1]!.text).toBe('SELECT 1');
  });

  it('supports tagged dollar quotes', () => {
    const slices = splitSqlStatements('SELECT $body$ ; $body$; SELECT 2', 'postgresql');
    expect(slices).toHaveLength(2);
    expect(slices[0]!.text).toBe('SELECT $body$ ; $body$');
  });

  it('does not treat $$ specially under mysql', () => {
    const slices = splitSqlStatements('SELECT $$ ; $$', 'mysql');
    expect(slices).toHaveLength(2);
  });

  it('does not split on semicolons inside backtick identifiers (mysql)', () => {
    const slices = splitSqlStatements('SELECT `a;b` FROM t; SELECT 2', 'mysql');
    expect(slices).toHaveLength(2);
    expect(slices[0]!.text).toBe('SELECT `a;b` FROM t');
  });

  it('does not split on semicolons inside double-quoted identifiers (postgresql)', () => {
    const slices = splitSqlStatements('SELECT "a;b" FROM t; SELECT 2', 'postgresql');
    expect(slices).toHaveLength(2);
    expect(slices[0]!.text).toBe('SELECT "a;b" FROM t');
  });
});

describe('maskSqlStringsAndComments', () => {
  it('returns output with the same length as the input', () => {
    const sql = "SELECT 'drop table x', `a;b` /* hidden */ -- tail\nFROM t";
    expect(maskSqlStringsAndComments(sql, 'mysql')).toHaveLength(sql.length);
    expect(maskSqlStringsAndComments(sql, 'postgresql')).toHaveLength(sql.length);
  });

  it('removes string and comment content while keeping quote delimiters', () => {
    const masked = maskSqlStringsAndComments("SELECT 'drop table x' -- drop", 'postgresql');
    expect(masked).not.toMatch(/drop/i);
    expect(masked).toContain("'");
    expect(masked.startsWith('SELECT ')).toBe(true);
  });

  it('masks dollar-quoted bodies but keeps the tags', () => {
    const masked = maskSqlStringsAndComments('SELECT $fn$ DROP TABLE x; $fn$', 'postgresql');
    expect(masked).not.toMatch(/drop/i);
    expect(masked).toContain('$fn$');
  });

  it('masks unterminated block comments to the end of input', () => {
    const masked = maskSqlStringsAndComments('SELECT 1 /* drop', 'postgresql');
    expect(masked).not.toMatch(/drop/i);
  });
});

describe('hasTopLevelKeyword', () => {
  it('finds keywords at depth 0 only', () => {
    expect(hasTopLevelKeyword('DELETE FROM a WHERE id = 1', 'where')).toBe(true);
    expect(hasTopLevelKeyword('DELETE FROM a USING (SELECT 1 WHERE true) s', 'where')).toBe(false);
  });

  it('is case-insensitive', () => {
    expect(hasTopLevelKeyword('select 1 LIMIT 5', 'limit')).toBe(true);
  });
});

describe('resolveCteBodyKeyword', () => {
  it('resolves the main body keyword after CTE definitions', () => {
    expect(resolveCteBodyKeyword('WITH t AS (SELECT 1) SELECT * FROM t')).toBe('select');
    expect(resolveCteBodyKeyword('WITH t AS (SELECT 1) INSERT INTO x SELECT * FROM t')).toBe('insert');
    expect(
      resolveCteBodyKeyword('WITH a AS (SELECT 1), b AS (SELECT 2) DELETE FROM x')
    ).toBe('delete');
  });

  it('returns null when no body keyword exists', () => {
    expect(resolveCteBodyKeyword('WITH t AS (SELECT 1)')).toBeNull();
  });
});
