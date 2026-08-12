import type { SupportedDriver } from './DbClient';
import { quoteIdentifier } from './sqlIdentifiers';

const IDENTIFIER_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

export interface BuildDeleteRowStatementInput {
  driver: SupportedDriver;
  table: string;
  pk: Record<string, unknown>;
  allowedColumns: string[];
}

export interface DeleteRowStatement {
  sql: string;
  params: unknown[];
}

export function buildDeleteRowStatement(input: BuildDeleteRowStatementInput): DeleteRowStatement {
  const tableName = normalizeIdentifier(input.table, 'table');
  const allowed = new Set(
    input.allowedColumns
      .map((name) => name.trim())
      .filter((name) => name.length > 0 && IDENTIFIER_RE.test(name))
  );

  const pkEntries = Object.entries(input.pk ?? {});
  if (pkEntries.length === 0) {
    throw new Error('Primary key values are required');
  }

  const whereParts = pkEntries.map(([pkColumn], index) => {
    const normalizedPk = normalizeColumn(pkColumn, allowed, 'primary key');
    return `${quoteIdentifier(input.driver, normalizedPk)} = ${placeholder(input.driver, index + 1)}`;
  });

  const sql = `DELETE FROM ${quoteIdentifier(input.driver, tableName)} WHERE ${whereParts.join(' AND ')}`;
  const params = pkEntries.map(([, pkValue]) => pkValue);
  return { sql, params };
}

function normalizeIdentifier(value: string, label: 'table'): string {
  const normalized = String(value ?? '').trim();
  if (!IDENTIFIER_RE.test(normalized)) {
    throw new Error(`Invalid ${label}: ${normalized}`);
  }
  return normalized;
}

function normalizeColumn(value: string, allowed: Set<string>, label: string): string {
  const normalized = String(value ?? '').trim();
  if (!IDENTIFIER_RE.test(normalized) || !allowed.has(normalized)) {
    throw new Error(`Invalid ${label} column: ${normalized}`);
  }
  return normalized;
}

function placeholder(driver: SupportedDriver, index: number): string {
  if (driver === 'mysql') {
    return '?';
  }
  return `$${index}`;
}
