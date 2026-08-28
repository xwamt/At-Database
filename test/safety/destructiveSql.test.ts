import { describe, expect, it } from 'vitest';
import { analyzeSqlSafety } from '../../src/safety/destructiveSql';

describe('analyzeSqlSafety', () => {
  it('flags DROP statements', () => {
    const analysis = analyzeSqlSafety('DROP TABLE users', 'postgresql');
    expect(analysis.dangerous).toBe(true);
    expect(analysis.reason).toBe('DROP statement');
    expect(analysis.findings).toEqual([
      { statementIndex: 0, statement: 'DROP TABLE users', reason: 'DROP statement' }
    ]);
  });

  it('flags TRUNCATE statements', () => {
    const analysis = analyzeSqlSafety('TRUNCATE TABLE users', 'mysql');
    expect(analysis.dangerous).toBe(true);
    expect(analysis.reason).toBe('TRUNCATE statement');
  });

  it('flags DELETE without WHERE', () => {
    const analysis = analyzeSqlSafety('DELETE FROM users', 'postgresql');
    expect(analysis.dangerous).toBe(true);
    expect(analysis.reason).toBe('DELETE without WHERE');
  });

  it('flags UPDATE without WHERE', () => {
    const analysis = analyzeSqlSafety('UPDATE users SET active = false', 'postgresql');
    expect(analysis.dangerous).toBe(true);
    expect(analysis.reason).toBe('UPDATE without WHERE');
  });

  it('allows UPDATE with WHERE', () => {
    expect(analyzeSqlSafety('UPDATE users SET active = false WHERE id = 1', 'postgresql')).toEqual({
      dangerous: false,
      findings: []
    });
  });

  it('allows SELECT', () => {
    expect(analyzeSqlSafety('SELECT 1', 'postgresql')).toEqual({
      dangerous: false,
      findings: []
    });
  });

  it('does not flag keywords inside string literals', () => {
    expect(analyzeSqlSafety("SELECT 'drop table x'", 'postgresql').dangerous).toBe(false);
  });

  it('does not flag keywords inside comments', () => {
    expect(analyzeSqlSafety('SELECT 1 -- drop', 'postgresql').dangerous).toBe(false);
    expect(analyzeSqlSafety('/* delete all */ SELECT 1', 'mysql').dangerous).toBe(false);
  });

  it('does not flag identifiers that merely contain keywords', () => {
    expect(analyzeSqlSafety('SELECT * FROM backup_dropped', 'postgresql').dangerous).toBe(false);
    expect(analyzeSqlSafety('SELECT * FROM drop_log WHERE id = 1', 'mysql').dangerous).toBe(false);
  });

  it('flags ALTER ... DROP but not plain ALTER', () => {
    const dropColumn = analyzeSqlSafety('ALTER TABLE t DROP COLUMN c', 'postgresql');
    expect(dropColumn.dangerous).toBe(true);
    expect(dropColumn.reason).toBe('ALTER ... DROP');

    expect(analyzeSqlSafety('ALTER TABLE t ADD COLUMN c int', 'postgresql').dangerous).toBe(false);
  });

  it('analyses each statement independently', () => {
    const analysis = analyzeSqlSafety('DELETE FROM a WHERE id=1; DELETE FROM b', 'postgresql');
    expect(analysis.dangerous).toBe(true);
    expect(analysis.findings).toHaveLength(1);
    expect(analysis.findings[0]).toEqual({
      statementIndex: 1,
      statement: 'DELETE FROM b',
      reason: 'DELETE without WHERE'
    });
  });

  it('is not fooled by WHERE inside a subquery', () => {
    const analysis = analyzeSqlSafety('DELETE FROM a USING (SELECT 1 WHERE true) s', 'postgresql');
    expect(analysis.dangerous).toBe(true);
    expect(analysis.reason).toBe('DELETE without WHERE');
  });

  it('does not flag DROP text inside dollar-quoted function bodies', () => {
    const sql =
      'CREATE FUNCTION f() RETURNS void AS $$ BEGIN EXECUTE \'DROP TABLE x\'; END $$ LANGUAGE plpgsql';
    expect(analyzeSqlSafety(sql, 'postgresql').dangerous).toBe(false);
  });

  it('flags writable CTEs without top-level WHERE', () => {
    const analysis = analyzeSqlSafety('WITH x AS (SELECT 1 WHERE true) DELETE FROM a', 'postgresql');
    expect(analysis.dangerous).toBe(true);
    expect(analysis.reason).toBe('DELETE without WHERE');
  });

  it('truncates very long statements in findings', () => {
    const longSql = `DELETE FROM ${'a'.repeat(600)}`;
    const analysis = analyzeSqlSafety(longSql, 'postgresql');
    expect(analysis.findings[0]!.statement.length).toBeLessThanOrEqual(501);
    expect(analysis.findings[0]!.statement.endsWith('…')).toBe(true);
  });

  it('reports multiple findings across statements', () => {
    const analysis = analyzeSqlSafety('DROP TABLE a; TRUNCATE b; SELECT 1', 'mysql');
    expect(analysis.findings.map((f) => f.reason)).toEqual([
      'DROP statement',
      'TRUNCATE statement'
    ]);
    expect(analysis.findings.map((f) => f.statementIndex)).toEqual([0, 1]);
  });
});
