import * as vscode from 'vscode';
import type { PendingGridChange } from '../db/buildGridCommitStatements';
import { rowsToCsv, rowsToJson } from '../db/export/csv';
import type { RebuildSqlOptions } from '../db/sqlPagination';
import { t } from '../i18n/t';

/**
 * Shared message-parsing helpers for QueryPanel and TableDataPanel. These used
 * to live as near-identical private copies in both panels (TASK-SQL-13).
 */

export interface PanelPageMessage {
  offset?: unknown;
  limit?: unknown;
  sort?: unknown;
  filter?: unknown;
  customWhere?: unknown;
  customOrderBy?: unknown;
}

export interface SortPayload {
  column: string;
  dir: 'asc' | 'desc';
}

export interface FilterPayload {
  column: string;
  value: string;
}

export function parseRequestId(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

export function escapeAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function parseSort(payload: unknown): SortPayload | undefined {
  if (!payload || typeof payload !== 'object') {
    return undefined;
  }
  const sortPayload = payload as { column?: unknown; dir?: unknown };
  if (typeof sortPayload.column !== 'string') {
    return undefined;
  }
  if (sortPayload.dir !== 'asc' && sortPayload.dir !== 'desc') {
    return undefined;
  }
  return { column: sortPayload.column, dir: sortPayload.dir };
}

export function parseFilter(payload: unknown): FilterPayload | undefined {
  if (!payload || typeof payload !== 'object') {
    return undefined;
  }
  const filterPayload = payload as { column?: unknown; value?: unknown };
  if (typeof filterPayload.column !== 'string' || typeof filterPayload.value !== 'string') {
    return undefined;
  }
  return { column: filterPayload.column, value: filterPayload.value };
}

/**
 * Superset of the two former per-panel versions: `customWhere`/`customOrderBy`
 * are only sent by the table-data grid and stay undefined for query results.
 */
export function parsePaginationOptions(message: PanelPageMessage): RebuildSqlOptions {
  return {
    offset: Number(message.offset ?? 0),
    limit: Number(message.limit ?? 50),
    sort: parseSort(message.sort),
    filter: parseFilter(message.filter),
    customWhere: typeof message.customWhere === 'string' ? message.customWhere : undefined,
    customOrderBy: typeof message.customOrderBy === 'string' ? message.customOrderBy : undefined
  };
}

export function parsePkPayload(payload: unknown): Record<string, unknown> {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('Primary key values are required');
  }
  const entries = Object.entries(payload as Record<string, unknown>).filter(
    ([key]) => key.trim().length > 0
  );
  if (entries.length === 0) {
    throw new Error('Primary key values are required');
  }
  return Object.fromEntries(entries);
}

export function parseGridChanges(payload: unknown): PendingGridChange[] {
  if (!Array.isArray(payload)) {
    return [];
  }
  const changes: PendingGridChange[] = [];
  for (const raw of payload) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      continue;
    }
    const item = raw as {
      type?: unknown;
      rowIndex?: unknown;
      pk?: unknown;
      values?: unknown;
    };
    if (item.type !== 'update' && item.type !== 'insert' && item.type !== 'delete') {
      continue;
    }
    const rowIndex = Number(item.rowIndex ?? -1);
    if (!Number.isInteger(rowIndex) || rowIndex < 0) {
      continue;
    }
    const change: PendingGridChange = {
      type: item.type,
      rowIndex
    };
    if (item.pk && typeof item.pk === 'object' && !Array.isArray(item.pk)) {
      change.pk = item.pk as Record<string, unknown>;
    }
    if (item.values && typeof item.values === 'object' && !Array.isArray(item.values)) {
      change.values = item.values as Record<string, unknown>;
    }
    changes.push(change);
  }
  return changes;
}

export interface ExportResultsMessage {
  format?: unknown;
  columns?: unknown;
  rows?: unknown;
}

export interface ParsedExportResults {
  format: 'csv' | 'json';
  columns: string[];
  rows: Array<Record<string, unknown>>;
}

/**
 * Validates the `exportResults` webview message. Returns null when there is
 * nothing exportable (no rows or no valid columns).
 */
export function parseExportResults(message: ExportResultsMessage): ParsedExportResults | null {
  const format = message.format === 'json' ? 'json' : 'csv';
  const columns = Array.isArray(message.columns)
    ? message.columns.filter((column): column is string => typeof column === 'string')
    : [];
  const rows = Array.isArray(message.rows)
    ? message.rows.filter(
        (row): row is Record<string, unknown> =>
          Boolean(row) && typeof row === 'object' && !Array.isArray(row)
      )
    : [];
  if (rows.length === 0 || (format === 'csv' && columns.length === 0)) {
    return null;
  }
  return { format, columns, rows };
}

/** UTF-8 BOM so Excel opens exported CSV files with the right encoding. */
const CSV_BOM = '\uFEFF';

/**
 * Shared `exportResults` handler: saves the rows currently shown in a grid
 * (already in memory on the webview side) as CSV or JSON. A cancelled save
 * dialog writes nothing and shows no message.
 */
export async function handleExportResults(
  message: ExportResultsMessage,
  defaultBaseName: string
): Promise<void> {
  const parsed = parseExportResults(message);
  if (!parsed) {
    return;
  }

  const saveUri = await vscode.window.showSaveDialog({
    defaultUri: vscode.Uri.file(`${defaultBaseName}.${parsed.format}`),
    filters:
      parsed.format === 'csv' ? { 'CSV Files': ['csv'] } : { 'JSON Files': ['json'] }
  });
  if (!saveUri) {
    return;
  }

  const content =
    parsed.format === 'csv'
      ? `${CSV_BOM}${rowsToCsv(parsed.columns, parsed.rows)}`
      : rowsToJson(parsed.rows);
  await vscode.workspace.fs.writeFile(saveUri, Buffer.from(content, 'utf8'));
  void vscode.window.showInformationMessage(
    t('Export completed: {path}', { path: saveUri.fsPath })
  );
}
