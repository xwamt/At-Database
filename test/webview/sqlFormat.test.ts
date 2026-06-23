import { describe, expect, it } from 'vitest';
import { formatSqlText } from '../../webview/utils/sqlFormat';

describe('formatSqlText', () => {
  it('formats a basic SELECT statement', () => {
    const formatted = formatSqlText('select id,name from users where id=1');
    expect(formatted).toContain('SELECT');
    expect(formatted).toContain('\nFROM\n');
    expect(formatted).toContain('users');
  });
});
