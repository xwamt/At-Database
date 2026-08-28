import type { ColumnMeta } from '../types';

export function columnName(column: string | ColumnMeta): string {
  return typeof column === 'string' ? column : column.name;
}

/** Serializes a single cell for CSV output (RFC 4180 quoting). */
export function escapeCsvCell(value: unknown): string {
  if (value === null || value === undefined) {
    return '';
  }
  if (typeof value === 'boolean') {
    return value ? 'true' : 'false';
  }
  if (typeof value === 'number') {
    return String(value);
  }
  if (Buffer.isBuffer(value)) {
    return `[BLOB ${value.length} bytes]`;
  }
  if (typeof value === 'object') {
    const json = JSON.stringify(value);
    return `"${json.replace(/"/g, '""')}"`;
  }

  const str = String(value);
  if (str.includes(',') || str.includes('"') || str.includes('\n') || str.includes('\r')) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/** Serializes one data row into a CSV line (no trailing newline). */
export function rowToCsvLine(colNames: string[], row: Record<string, unknown>): string {
  return colNames.map((col) => escapeCsvCell(row[col])).join(',');
}

/**
 * Converts an array of rows with column headers to CSV format compliant with
 * RFC 4180.
 */
export function rowsToCsv(
  columns: Array<string | ColumnMeta>,
  rows: Array<Record<string, unknown>>
): string {
  const colNames = columns.map(columnName);
  const lines: string[] = [colNames.map(escapeCsvCell).join(',')];
  for (const row of rows) {
    lines.push(rowToCsvLine(colNames, row));
  }
  return lines.join('\n');
}

/**
 * Serializes rows as a pretty-printed JSON array. BigInt values become
 * strings (JSON.stringify would throw on them); Date values serialize to ISO
 * strings via their own toJSON.
 */
export function rowsToJson(rows: Array<Record<string, unknown>>): string {
  return JSON.stringify(
    rows,
    (_key, value) => (typeof value === 'bigint' ? value.toString() : value),
    2
  );
}
