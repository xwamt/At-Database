import type { SupportedDriver } from './DbClient';
import { quoteIdentifier } from './sqlIdentifiers';

const IDENTIFIER_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

export interface BuildInsertRowStatementInput {
  driver: SupportedDriver;
  table: string;
  values: Record<string, unknown>;
  allowedColumns: string[];
}

export interface InsertRowStatement {
  sql: string;
  params: unknown[];
}

export function buildInsertRowStatement(input: BuildInsertRowStatementInput): InsertRowStatement {
  const tableName = normalizeIdentifier(input.table, 'table');
  const allowed = new Set(
    input.allowedColumns
      .map((name) => name.trim())
      .filter((name) => name.length > 0 && IDENTIFIER_RE.test(name))
  );

  const entries = Object.entries(input.values ?? {}).filter(([column]) => {
    const normalized = String(column ?? '').trim();
    return IDENTIFIER_RE.test(normalized) && allowed.has(normalized);
  });

  if (entries.length === 0) {
    throw new Error('No columns to insert');
  }

  const columns = entries.map(([column]) => normalizeColumn(column, allowed, 'insert'));
  const params = entries.map(([, value]) => value);
  const placeholders = columns.map((_, index) => placeholder(input.driver, index + 1));

  const sql = `INSERT INTO ${quoteIdentifier(input.driver, tableName)} (${columns.map((col) => quoteIdentifier(input.driver, col)).join(', ')}) VALUES (${placeholders.join(', ')})`;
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
