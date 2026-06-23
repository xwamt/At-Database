import { describe, expect, it } from 'vitest';
import { analyzeSqlSafety } from '../../src/safety/destructiveSql';

describe('analyzeSqlSafety', () => {
  it('flags DROP statements', () => {
    expect(analyzeSqlSafety('DROP TABLE users')).toEqual({
      dangerous: true,
      reason: 'DROP statement'
    });
  });

  it('flags TRUNCATE statements', () => {
    expect(analyzeSqlSafety('TRUNCATE TABLE users')).toEqual({
      dangerous: true,
      reason: 'TRUNCATE statement'
    });
  });

  it('flags DELETE without WHERE', () => {
    expect(analyzeSqlSafety('DELETE FROM users')).toEqual({
      dangerous: true,
      reason: 'DELETE without WHERE'
    });
  });

  it('flags UPDATE without WHERE', () => {
    expect(analyzeSqlSafety('UPDATE users SET active = false')).toEqual({
      dangerous: true,
      reason: 'UPDATE without WHERE'
    });
  });

  it('allows UPDATE with WHERE', () => {
    expect(analyzeSqlSafety('UPDATE users SET active = false WHERE id = 1')).toEqual({
      dangerous: false
    });
  });

  it('allows SELECT', () => {
    expect(analyzeSqlSafety('SELECT 1')).toEqual({
      dangerous: false
    });
  });
});
