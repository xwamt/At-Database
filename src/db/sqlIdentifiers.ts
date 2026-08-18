import type { SupportedDriver } from './DbClient';

export function quoteIdentifier(driver: SupportedDriver, identifier: string): string {
  if (driver === 'mysql') {
    return `\`${identifier.replace(/`/g, '``')}\``;
  }
  return `"${identifier.replace(/"/g, '""')}"`;
}

export function buildSelectAllFromTable(driver: SupportedDriver, table: string): string {
  return `SELECT * FROM ${quoteIdentifier(driver, table)}`;
}

export function placeholder(driver: SupportedDriver, index: number): string {
  if (driver === 'mysql') {
    return '?';
  }
  return `$${index}`;
}
