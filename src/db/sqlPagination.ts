import type { SupportedDriver } from './DbClient';
import { placeholder, quoteIdentifier } from './sqlIdentifiers';

export interface SqlSortOption {
  column: string;
  dir: 'asc' | 'desc';
}

export interface SqlFilterOption {
  column: string;
  value: string;
}

export interface RebuildSqlOptions {
  offset?: number;
  limit?: number;
  sort?: SqlSortOption;
  filter?: SqlFilterOption;
}

export interface RebuiltSql {
  sql: string;
  params: unknown[];
}

const IDENTIFIER_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

export function rebuildSql(
  driver: SupportedDriver,
  baseSql: string,
  options: RebuildSqlOptions,
  allowedColumns: string[]
): RebuiltSql {
  const normalizedBaseSql = baseSql.trim().replace(/;+\s*$/g, '');
  if (!normalizedBaseSql) {
    throw new Error('Base SQL is required');
  }

  const allowed = new Set(
    allowedColumns
      .map((column) => column.trim())
      .filter((column) => column.length > 0 && IDENTIFIER_RE.test(column))
  );

  const clauses: string[] = [];
  const params: unknown[] = [];

  if (options.filter) {
    const filterColumn = normalizeColumn(options.filter.column, allowed, 'filter');
    const filterValue = String(options.filter.value ?? '').trim();
    if (filterValue) {
      params.push(`%${filterValue.toLowerCase()}%`);
      clauses.push(
        `WHERE LOWER(CONCAT('', ${quoteIdentifier(driver, filterColumn)})) LIKE ${placeholder(driver, params.length)}`
      );
    }
  }

  if (options.sort) {
    const sortColumn = normalizeColumn(options.sort.column, allowed, 'sort');
    const sortDirection = normalizeSortDirection(options.sort.dir);
    clauses.push(`ORDER BY ${quoteIdentifier(driver, sortColumn)} ${sortDirection}`);
  }

  if (options.limit !== undefined) {
    const limit = normalizeLimit(options.limit);
    const offset = normalizeOffset(options.offset ?? 0);
    clauses.push(`LIMIT ${limit} OFFSET ${offset}`);
  } else if (options.offset !== undefined) {
    throw new Error('Offset requires limit');
  }

  return {
    sql: `SELECT * FROM (${normalizedBaseSql}) AS atdb_page ${clauses.join(' ')}`.trim(),
    params
  };
}

function normalizeColumn(column: string, allowed: Set<string>, label: 'sort' | 'filter'): string {
  const normalized = String(column ?? '').trim();
  if (!IDENTIFIER_RE.test(normalized) || !allowed.has(normalized)) {
    throw new Error(`Invalid ${label} column: ${normalized}`);
  }
  return normalized;
}

function normalizeSortDirection(dir: 'asc' | 'desc'): 'ASC' | 'DESC' {
  if (dir === 'asc') {
    return 'ASC';
  }
  if (dir === 'desc') {
    return 'DESC';
  }
  throw new Error(`Invalid sort direction: ${String(dir)}`);
}

function normalizeOffset(offset: number): number {
  if (!Number.isInteger(offset) || offset < 0) {
    throw new Error(`Invalid offset: ${String(offset)}`);
  }
  return offset;
}

function normalizeLimit(limit: number): number {
  if (!Number.isInteger(limit) || limit <= 0 || limit > 1000) {
    throw new Error(`Invalid limit: ${String(limit)}`);
  }
  return limit;
}
