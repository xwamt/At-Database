import { describe, expect, it } from 'vitest';
import { formatSqlText } from '../../webview/utils/sqlFormat';

describe('formatSqlText', () => {
  it('formats a basic SELECT statement', () => {
    const formatted = formatSqlText('select id,name from users where id=1');
    expect(formatted).toContain('SELECT');
    expect(formatted).toContain('\nFROM\n');
    expect(formatted).toContain('users');
  });

  it('uppercases keywords', () => {
    const formatted = formatSqlText('select 1 where 1=1 order by 1');
    expect(formatted).toContain('WHERE');
    expect(formatted).toContain('ORDER BY');
  });

  it('separates multiple queries with a blank line', () => {
    const formatted = formatSqlText('select 1; select 2;');
    expect(formatted).toBe('SELECT\n  1;\n\nSELECT\n  2;');
  });

  it('returns the input unchanged when it cannot be parsed', () => {
    const broken = 'select "unterminated';
    expect(formatSqlText(broken)).toBe(broken);
  });
});
