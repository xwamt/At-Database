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
  customWhere?: string;
  customOrderBy?: string;
}

export interface RebuiltSql {
  sql: string;
  params: unknown[];
  countSql: string;
  countParams: unknown[];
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

  const whereClauses: string[] = [];
  const whereParams: unknown[] = [];

  const customWhere = options.customWhere?.trim();
  if (customWhere) {
    const strippedWhere = customWhere.replace(/^WHERE\s+/i, '').trim();
    if (strippedWhere) {
      whereClauses.push(`WHERE ${strippedWhere}`);
    }
  } else if (options.filter) {
    const filterColumn = normalizeColumn(options.filter.column, allowed, 'filter');
    const filterValue = String(options.filter.value ?? '').trim();
    if (filterValue) {
      whereParams.push(`%${filterValue.toLowerCase()}%`);
      whereClauses.push(
        `WHERE LOWER(CONCAT('', ${quoteIdentifier(driver, filterColumn)})) LIKE ${placeholder(driver, whereParams.length)}`
      );
    }
  }

  const orderClauses: string[] = [];
  const customOrderBy = options.customOrderBy?.trim();
  if (customOrderBy) {
    const strippedOrderBy = customOrderBy.replace(/^ORDER\s+BY\s+/i, '').trim();
    if (strippedOrderBy) {
      orderClauses.push(`ORDER BY ${strippedOrderBy}`);
    }
  } else if (options.sort) {
    const sortColumn = normalizeColumn(options.sort.column, allowed, 'sort');
    const sortDirection = normalizeSortDirection(options.sort.dir);
    orderClauses.push(`ORDER BY ${quoteIdentifier(driver, sortColumn)} ${sortDirection}`);
  }

  const paginationClauses: string[] = [];
  if (options.limit !== undefined) {
    const limit = normalizeLimit(options.limit);
    const offset = normalizeOffset(options.offset ?? 0);
    paginationClauses.push(`LIMIT ${limit} OFFSET ${offset}`);
  } else if (options.offset !== undefined) {
    throw new Error('Offset requires limit');
  }

  const baseWithWhere = whereClauses.length > 0
    ? `SELECT * FROM (${normalizedBaseSql}) AS atdb_page ${whereClauses.join(' ')}`
    : `SELECT * FROM (${normalizedBaseSql}) AS atdb_page`;
  const countSql = `SELECT COUNT(*) AS total_count FROM (${baseWithWhere}) AS atdb_count`;
  const sql = `${baseWithWhere} ${orderClauses.join(' ')} ${paginationClauses.join(' ')}`.trim();

  return {
    sql,
    params: [...whereParams],
    countSql,
    countParams: [...whereParams]
  };
}

export function parseTotalCount(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.trunc(value);
  }
  if (typeof value === 'bigint') {
    return Number(value);
  }
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    return Number(value.trim());
  }
  return undefined;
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
