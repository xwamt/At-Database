import type { SupportedDriver } from './DbClient';

export function quoteIdentifier(driver: SupportedDriver, identifier: string): string {
  if (driver === 'mysql') {
    return `\`${identifier.replace(/`/g, '``')}\``;
  }
  return `"${identifier.replace(/"/g, '""')}"`;
}

/**
 * Quotes a possibly schema-qualified table reference. Each part is quoted
 * separately (`"schema"."table"`); MySQL has no schema concept beyond the
 * database, so the schema is ignored there.
 */
export function quoteQualifiedName(
  driver: SupportedDriver,
  table: string,
  schema?: string
): string {
  const quotedTable = quoteIdentifier(driver, table);
  if (!schema || driver === 'mysql') {
    return quotedTable;
  }
  return `${quoteIdentifier(driver, schema)}.${quotedTable}`;
}

export function buildSelectAllFromTable(
  driver: SupportedDriver,
  table: string,
  schema?: string
): string {
  return `SELECT * FROM ${quoteQualifiedName(driver, table, schema)}`;
}

export function placeholder(driver: SupportedDriver, index: number): string {
  if (driver === 'mysql') {
    return '?';
  }
  return `$${index}`;
}
