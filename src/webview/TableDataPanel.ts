import { randomUUID } from 'node:crypto';
import * as vscode from 'vscode';
import type { ConnectionConfig } from '../config/schema';
import type { ConnectionService } from '../db/ConnectionService';
import type { DbClient, DbConnectOptions, SupportedDriver } from '../db/DbClient';
import { buildGridCommitStatements, type PendingGridChange } from '../db/buildGridCommitStatements';
import { enrichQueryResult } from '../db/enrichResult';
import { parseTotalCount, rebuildSql, type RebuildSqlOptions } from '../db/sqlPagination';
import { buildSelectAllFromTable, quoteIdentifier } from '../db/sqlIdentifiers';
import { resolveTableSchema } from '../db/driverTableContext';
import { isBinaryDataType, resolveTableEditability } from '../db/tableMeta';
import { withTimeout } from '../db/withTimeout';
import { renderWebviewHtml } from './html';
import { webviewStyles } from './assets';
import { registerPanel } from './panelTracker';
import { registerQueryPanel, unregisterQueryPanel } from './panelRegistry';
import { themeBodyClass } from './theme';
import { getAllWebviewStrings, t } from '../i18n/t';
import { analyzeSqlSafety } from '../safety/destructiveSql';

interface TableDataMessage {
  type?: string;
  panelId?: unknown;
  offset?: unknown;
  limit?: unknown;
  sort?: unknown;
  filter?: unknown;
  customWhere?: unknown;
  customOrderBy?: unknown;
  changes?: unknown;
  sql?: unknown;
  requestId?: unknown;
  approved?: unknown;
}

interface TableMetaPayload {
  editable: boolean;
  primaryKeyColumns: string[];
  readOnlyColumns: string[];
  reason?: string;
}

const activeDataPanels = new Map<string, { panel: vscode.WebviewPanel; panelId: string }>();

/**
 * Builds the base SELECT for the data grid. Binary columns are replaced by a
 * byte-length placeholder expression (aliased back to the original column
 * name) so BLOB payloads are never transferred to the webview. Exported for
 * tests.
 */
export function buildProjectedSelect(
  driver: SupportedDriver,
  table: string,
  columns: Array<{ name: string; dataType: string }>
): string {
  if (columns.length === 0 || !columns.some((column) => isBinaryDataType(column.dataType))) {
    return buildSelectAllFromTable(driver, table);
  }
  const lengthFn = driver === 'mysql' ? 'LENGTH' : 'octet_length';
  const projection = columns
    .map((column) => {
      const quoted = quoteIdentifier(driver, column.name);
      return isBinaryDataType(column.dataType) ? `${lengthFn}(${quoted}) AS ${quoted}` : quoted;
    })
    .join(', ');
  return `SELECT ${projection} FROM ${quoteIdentifier(driver, table)}`;
}

/**
 * Cache key for the COUNT(*) query: only the clauses that can change the
 * total row count take part (sort/offset/limit never do). Exported for tests.
 */
export function buildCountCacheKey(options: RebuildSqlOptions): string {
  return JSON.stringify({
    filter: options.filter
      ? { column: options.filter.column, value: options.filter.value }
      : null,
    customWhere: options.customWhere?.trim() || null
  });
}

export class TableDataPanel {
  static open(
    context: vscode.ExtensionContext,
    connection: ConnectionConfig,
    database: string,
    table: string,
    connectionService: ConnectionService,
    getClient: (driver: SupportedDriver) => DbClient
  ): void {
    const panelKey = `${connection.id}:${database}:${table}`;
    const existing = activeDataPanels.get(panelKey);
    if (existing) {
      existing.panel.reveal(vscode.ViewColumn.Active);
      existing.panel.webview.postMessage({ type: 'reload', panelId: existing.panelId });
      return;
    }

    const panelId = randomUUID();
    let baseSql = buildSelectAllFromTable(connection.driver, table);
    const schema = resolveTableSchema(connection.driver, database);
    const pendingConfirms = new Map<string, { sql: string; sourceRequestId?: string }>();
    let columnMeta: Array<{ name: string; dataType: string }> = [];
    let cachedCount: { key: string; total: number | undefined } | undefined;
    let tableMeta: TableMetaPayload = {
      editable: false,
      primaryKeyColumns: [],
      readOnlyColumns: []
    };

    const runSql = <T>(fn: (options: DbConnectOptions) => Promise<T>): Promise<T> =>
      withTimeout(
        connectionService.withSql(connection.id, fn, { database }),
        30_000,
        t('Query timed out after 30s')
      );

    try {
      registerQueryPanel(panelId, connection);
    } catch (error) {
      if (error instanceof Error && error.message === 'MAX_PANELS') {
        void vscode.window.showWarningMessage(
          t('AT Database supports up to 8 query panels. Close an existing tab and try again.')
        );
        return;
      }
      throw error;
    }

    const panel = vscode.window.createWebviewPanel(
      'dbTableData',
      `${table}@${database}`,
      vscode.ViewColumn.One,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [context.extensionUri]
      }
    );

    activeDataPanels.set(panelKey, { panel, panelId });

    registerPanel(panel);
    const themeClass = themeBodyClass();

    panel.webview.html = renderWebviewHtml(
      panel.webview,
      {
        script: vscode.Uri.joinPath(context.extensionUri, 'dist', 'webview', 'table-data.js'),
        styles: webviewStyles(context, 'table-data')
      },
      {
        panelId,
        bodyAttributes: `class="${themeClass}" data-table-name="${escapeAttr(table)}" data-database="${escapeAttr(database)}" data-schema="${escapeAttr(schema)}" data-driver="${escapeAttr(connection.driver)}" data-connection-label="${escapeAttr(connection.label)}"`,
        strings: getAllWebviewStrings()
      }
    );

    panel.webview.onDidReceiveMessage(async (message: TableDataMessage) => {
      if (message.panelId !== panelId) {
        return;
      }

      const client = getClient(connection.driver);

      if (message.type === 'ready' || message.type === 'reload') {
        try {
          const [structure, isView] = await Promise.all([
            runSql((options) => client.getTableStructure(options, database, table)),
            runSql((options) => client.isView(options, database, table))
          ]);
          // structure.columns carries name + dataType, so a separate
          // listColumns round-trip is unnecessary.
          columnMeta = structure.columns.map((column) => ({
            name: column.name,
            dataType: column.dataType
          }));
          baseSql = buildProjectedSelect(connection.driver, table, columnMeta);
          const editability = resolveTableEditability({ structure, isView });
          tableMeta = {
            editable: editability.editable,
            primaryKeyColumns: editability.primaryKeyColumns,
            readOnlyColumns: structure.columns
              .filter((column) => isBinaryDataType(column.dataType))
              .map((column) => column.name),
            reason: editability.reason
          };
          const pageOptions: RebuildSqlOptions = { limit: 50, offset: 0 };
          const page = rebuildSql(
            connection.driver,
            baseSql,
            pageOptions,
            columnMeta.map((column) => column.name)
          );
          const [dataResult, countResult] = await Promise.all([
            runSql((options) => client.executeQuery(options, page.sql, page.params)),
            runSql((options) => client.executeQuery(options, page.countSql, page.countParams)).catch(() => null)
          ]);
          const totalCount = parseTotalCount(
            countResult?.rows?.[0]?.total_count ??
            countResult?.rows?.[0]?.TOTAL_COUNT ??
            (countResult?.rows?.[0] ? Object.values(countResult.rows[0])[0] : undefined)
          );
          cachedCount = { key: buildCountCacheKey(pageOptions), total: totalCount };
          const result = enrichQueryResult(
            { ...dataResult, totalCount: totalCount ?? dataResult.totalCount },
            columnMeta
          );
          panel.webview.postMessage({
            type: 'queryResult',
            panelId,
            result,
            tableMeta
          });
        } catch (error) {
          panel.webview.postMessage({
            type: 'queryError',
            panelId,
            message: error instanceof Error ? error.message : String(error)
          });
        }
        return;
      }

      if (message.type === 'getTableStructure') {
        try {
          const structure = await runSql((options) =>
            client.getTableStructure(options, database, table)
          );
          panel.webview.postMessage({
            type: 'structureResult',
            panelId,
            structure
          });
        } catch (error) {
          panel.webview.postMessage({
            type: 'structureError',
            panelId,
            message: error instanceof Error ? error.message : String(error)
          });
        }
        return;
      }

      if (message.type === 'fetchPage') {
        const requestId = parseRequestId(message.requestId);
        try {
          const pageOptions = parsePaginationOptions(message);
          const page = rebuildSql(
            connection.driver,
            baseSql,
            pageOptions,
            columnMeta.map((column) => column.name)
          );
          const countKey = buildCountCacheKey(pageOptions);
          let totalCount: number | undefined;
          let dataResult;
          if (cachedCount && cachedCount.key === countKey && cachedCount.total !== undefined) {
            // Filters have not changed since the last page: reuse the cached
            // total and skip the COUNT(*) round-trip.
            totalCount = cachedCount.total;
            dataResult = await runSql((options) => client.executeQuery(options, page.sql, page.params));
          } else {
            const [pageResult, countResult] = await Promise.all([
              runSql((options) => client.executeQuery(options, page.sql, page.params)),
              runSql((options) => client.executeQuery(options, page.countSql, page.countParams)).catch(() => null)
            ]);
            dataResult = pageResult;
            totalCount = parseTotalCount(
              countResult?.rows?.[0]?.total_count ??
              countResult?.rows?.[0]?.TOTAL_COUNT ??
              (countResult?.rows?.[0] ? Object.values(countResult.rows[0])[0] : undefined)
            );
            cachedCount = { key: countKey, total: totalCount };
          }
          const result = enrichQueryResult(
            { ...dataResult, totalCount: totalCount ?? dataResult.totalCount },
            columnMeta
          );
          panel.webview.postMessage({ type: 'pageResult', panelId, requestId, result, tableMeta });
        } catch (error) {
          panel.webview.postMessage({
            type: 'queryError',
            panelId,
            requestId,
            message: error instanceof Error ? error.message : String(error)
          });
        }
        return;
      }

      if (message.type === 'confirmDestructive') {
        const requestId = String(message.requestId ?? '');
        const approved = message.approved === true;
        const pending = pendingConfirms.get(requestId);
        if (!pending) return;

        pendingConfirms.delete(requestId);
        if (!approved) {
          panel.webview.postMessage({
            type: 'queryError',
            panelId,
            requestId: pending.sourceRequestId,
            message: t('Destructive SQL execution cancelled.')
          });
          return;
        }

        try {
          const result = await runSql((options) => client.executeQuery(options, pending.sql));
          cachedCount = undefined;
          panel.webview.postMessage({
            type: 'customSqlResult',
            panelId,
            requestId: pending.sourceRequestId,
            result,
            isCustom: true
          });
        } catch (error) {
          panel.webview.postMessage({
            type: 'queryError',
            panelId,
            requestId: pending.sourceRequestId,
            message: error instanceof Error ? error.message : String(error)
          });
        }
        return;
      }

      if (message.type === 'executeSql') {
        const sql = String(message.sql ?? '').trim();
        if (!sql) return;
        const sourceRequestId = parseRequestId(message.requestId);

        const safety = analyzeSqlSafety(sql);
        if (safety.dangerous) {
          const requestId = randomUUID();
          pendingConfirms.set(requestId, { sql, sourceRequestId });
          panel.webview.postMessage({
            type: 'requestConfirm',
            panelId,
            requestId,
            sql,
            reason: safety.reason
          });
          return;
        }

        try {
          const result = await runSql((options) => client.executeQuery(options, sql));
          cachedCount = undefined;
          panel.webview.postMessage({
            type: 'customSqlResult',
            panelId,
            requestId: sourceRequestId,
            result,
            isCustom: true
          });
        } catch (error) {
          panel.webview.postMessage({
            type: 'queryError',
            panelId,
            requestId: sourceRequestId,
            message: error instanceof Error ? error.message : String(error)
          });
        }
        return;
      }

      if (message.type === 'commit') {
        try {
          if (columnMeta.length === 0) {
            columnMeta = await runSql((options) => client.listColumns(options, database, table));
            baseSql = buildProjectedSelect(connection.driver, table, columnMeta);
          }
          const statements = buildGridCommitStatements({
            driver: connection.driver,
            table,
            changes: parseGridChanges(message.changes),
            allowedColumns: columnMeta.map((column) => column.name)
          });
          await runSql((options) => client.executeTransaction(options, statements));
          cachedCount = undefined;
          const result = enrichQueryResult(
            await runSql((options) => client.executeQuery(options, `${baseSql} LIMIT 50`)),
            columnMeta
          );
          panel.webview.postMessage({ type: 'queryResult', panelId, result, tableMeta });
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          void vscode.window.showErrorMessage(t('Save connection failed: {error}', { error: message }));
          panel.webview.postMessage({
            type: 'commitError',
            panelId,
            message
          });
        }
        return;
      }

      if (message.type === 'rollback') {
        panel.webview.postMessage({ type: 'rollbackAck', panelId });
      }
    });

    panel.onDidDispose(() => {
      if (activeDataPanels.get(panelKey)?.panel === panel) {
        activeDataPanels.delete(panelKey);
      }
      unregisterQueryPanel(panelId);
    });
  }
}

function parseRequestId(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function escapeAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function parsePaginationOptions(message: TableDataMessage): RebuildSqlOptions {
  return {
    offset: Number(message.offset ?? 0),
    limit: Number(message.limit ?? 50),
    sort: parseSort(message.sort),
    filter: parseFilter(message.filter),
    customWhere: typeof message.customWhere === 'string' ? message.customWhere : undefined,
    customOrderBy: typeof message.customOrderBy === 'string' ? message.customOrderBy : undefined
  };
}

function parseSort(payload: unknown): { column: string; dir: 'asc' | 'desc' } | undefined {
  if (!payload || typeof payload !== 'object') return undefined;
  const sortPayload = payload as { column?: unknown; dir?: unknown };
  if (typeof sortPayload.column !== 'string') return undefined;
  if (sortPayload.dir !== 'asc' && sortPayload.dir !== 'desc') return undefined;
  return { column: sortPayload.column, dir: sortPayload.dir };
}

function parseFilter(payload: unknown): { column: string; value: string } | undefined {
  if (!payload || typeof payload !== 'object') return undefined;
  const filterPayload = payload as { column?: unknown; value?: unknown };
  if (typeof filterPayload.column !== 'string' || typeof filterPayload.value !== 'string') {
    return undefined;
  }
  return { column: filterPayload.column, value: filterPayload.value };
}

function parseGridChanges(payload: unknown): PendingGridChange[] {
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
    if (
      item.type !== 'update' &&
      item.type !== 'insert' &&
      item.type !== 'delete'
    ) {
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
