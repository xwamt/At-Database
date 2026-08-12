import { describe, expect, it } from 'vitest';
import { buildSelectAllFromTable, quoteIdentifier } from '../../src/db/sqlIdentifiers';

describe('sqlIdentifiers', () => {
  it('quotes MySQL identifiers with backticks', () => {
    expect(quoteIdentifier('mysql', 'config_info')).toBe('`config_info`');
  });

  it('quotes PostgreSQL identifiers with double quotes', () => {
    expect(quoteIdentifier('postgresql', 'config_info')).toBe('"config_info"');
  });

  it('builds driver-specific SELECT * FROM table SQL', () => {
    expect(buildSelectAllFromTable('mysql', 'config_info')).toBe('SELECT * FROM `config_info`');
    expect(buildSelectAllFromTable('postgresql', 'config_info')).toBe(
      'SELECT * FROM "config_info"'
    );
  });
});
