import type { SupportedDriver } from './DbClient';

const IDENTIFIER_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

export interface BuildUpdateCellStatementInput {
  driver: SupportedDriver;
  table: string;
  column: string;
  value: unknown;
  pk: Record<string, unknown>;
  allowedColumns: string[];
}

export interface UpdateCellStatement {
  sql: string;
  params: unknown[];
}

export function buildUpdateCellStatement(
  input: BuildUpdateCellStatementInput
): UpdateCellStatement {
  const tableName = normalizeIdentifier(input.table, 'table');
  const allowed = new Set(
    input.allowedColumns
      .map((name) => name.trim())
      .filter((name) => name.length > 0 && IDENTIFIER_RE.test(name))
  );

  const updateColumn = normalizeColumn(input.column, allowed, 'update');
  const pkEntries = Object.entries(input.pk ?? {});
  if (pkEntries.length === 0) {
    throw new Error('Primary key values are required');
  }

  const whereParts = pkEntries.map(([pkColumn], index) => {
    const normalizedPk = normalizeColumn(pkColumn, allowed, 'primary key');
    return `${quoteIdentifier(input.driver, normalizedPk)} = ${placeholder(input.driver, index + 2)}`;
  });

  const sql = `UPDATE ${quoteIdentifier(input.driver, tableName)} SET ${quoteIdentifier(input.driver, updateColumn)} = ${placeholder(input.driver, 1)} WHERE ${whereParts.join(' AND ')}`;
  const params = [input.value, ...pkEntries.map(([, pkValue]) => pkValue)];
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

function quoteIdentifier(driver: SupportedDriver, identifier: string): string {
  if (driver === 'mysql') {
    return `\`${identifier}\``;
  }
  return `"${identifier}"`;
}

function placeholder(driver: SupportedDriver, index: number): string {
  if (driver === 'mysql') {
    return '?';
  }
  return `$${index}`;
}
