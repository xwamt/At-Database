import { describe, expect, it } from 'vitest';
import {
  buildSelectAllFromTable,
  placeholder,
  quoteIdentifier,
  quoteQualifiedName
} from '../../src/db/sqlIdentifiers';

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

  it('schema-qualifies SELECT * FROM table SQL for postgresql', () => {
    expect(buildSelectAllFromTable('postgresql', 'orders', 'sales')).toBe(
      'SELECT * FROM "sales"."orders"'
    );
  });
});

describe('quoteQualifiedName', () => {
  it('qualifies postgresql tables with their schema, quoting both parts', () => {
    expect(quoteQualifiedName('postgresql', 'orders', 'sales')).toBe('"sales"."orders"');
    expect(quoteQualifiedName('postgresql', 'we"ird', 'sa"les')).toBe('"sa""les"."we""ird"');
  });

  it('returns only the table when no schema is given', () => {
    expect(quoteQualifiedName('postgresql', 'orders')).toBe('"orders"');
  });

  it('ignores the schema for mysql (database is the schema)', () => {
    expect(quoteQualifiedName('mysql', 'orders', 'sales')).toBe('`orders`');
  });
});

describe('placeholder', () => {
  it('uses question marks for mysql', () => {
    expect(placeholder('mysql', 3)).toBe('?');
  });

  it('uses positional markers for postgresql', () => {
    expect(placeholder('postgresql', 3)).toBe('$3');
  });
});
