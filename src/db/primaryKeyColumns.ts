type RowReader = (row: Record<string, unknown>, field: string) => unknown;

function readField(row: Record<string, unknown>, field: string): unknown {
  if (field in row) {
    return row[field];
  }
  const upper = field.toUpperCase();
  if (upper in row) {
    return row[upper];
  }
  const lower = field.toLowerCase();
  if (lower in row) {
    return row[lower];
  }
  return undefined;
}

export function mapPrimaryKeyColumnRows(
  rows: Array<Record<string, unknown>>,
  reader: RowReader = readField
): string[] {
  return rows
    .map((row) => String(reader(row, 'column_name') ?? '').trim())
    .filter((name) => name.length > 0);
}

/** PostgreSQL: query PRIMARY KEY via information_schema constraints. */
export const PG_PRIMARY_KEY_COLUMNS_SQL = `SELECT kcu.column_name
 FROM information_schema.table_constraints tc
 JOIN information_schema.key_column_usage kcu
   ON tc.constraint_name = kcu.constraint_name
  AND tc.table_schema = kcu.table_schema
  AND tc.table_name = kcu.table_name
WHERE tc.constraint_type = 'PRIMARY KEY'
  AND tc.table_schema = $2
  AND tc.table_name = $1
ORDER BY kcu.ordinal_position`;

/**
 * PostgreSQL: bulk variant of {@link PG_PRIMARY_KEY_COLUMNS_SQL} covering
 * every table of one schema ($1 = schema); rows carry `table_name` so the
 * caller can group them.
 */
export const PG_PRIMARY_KEY_COLUMNS_BULK_SQL = `SELECT tc.table_name, kcu.column_name
 FROM information_schema.table_constraints tc
 JOIN information_schema.key_column_usage kcu
   ON tc.constraint_name = kcu.constraint_name
  AND tc.table_schema = kcu.table_schema
  AND tc.table_name = kcu.table_name
WHERE tc.constraint_type = 'PRIMARY KEY'
  AND tc.table_schema = $1
ORDER BY tc.table_name, kcu.ordinal_position`;

/** MySQL: derive PK columns from statistics rows (index_name = PRIMARY). */
export function extractMysqlPrimaryKeyColumns(
  statisticsRows: Array<Record<string, unknown>>,
  reader: RowReader = readField
): string[] {
  return statisticsRows
    .filter((row) => String(reader(row, 'index_name') ?? '') === 'PRIMARY')
    .map((row) => String(reader(row, 'column_name') ?? '').trim())
    .filter((name) => name.length > 0);
}

/** PostgreSQL fallback: derive PK from pg_index rows flagged primary. */
export function extractPgPrimaryKeyFromIndexRows(
  indexRows: Array<Record<string, unknown>>
): string[] {
  for (const row of indexRows) {
    if (!row.is_primary) {
      continue;
    }
    const columns = row.column_names;
    if (Array.isArray(columns)) {
      return columns.map((value) => String(value));
    }
  }
  return [];
}
