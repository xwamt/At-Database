import { randomUUID } from 'node:crypto';
import * as vscode from 'vscode';
import type { ConnectionConfig } from '../config/schema';
import type { ConnectionService } from '../db/ConnectionService';
import type { DbClient, DbConnectOptions, SupportedDriver } from '../db/DbClient';
import { buildGridCommitStatements, type PendingGridChange } from '../db/buildGridCommitStatements';
import { enrichQueryResult } from '../db/enrichResult';
import { parseTotalCount, rebuildSql, type RebuildSqlOptions } from '../db/sqlPagination';
import { buildSelectAllFromTable, quoteIdentifier, quoteQualifiedName } from '../db/sqlIdentifiers';
import { resolveTableSchema } from '../db/driverTableContext';
import { isBinaryDataType, resolveTableEditability } from '../db/tableMeta';
import { withTimeout } from '../db/withTimeout';
import { renderWebviewHtml } from './html';
import { webviewStyles } from './assets';
import {
  escapeAttr,
  handleExportResults,
  parseGridChanges,
  parsePaginationOptions,
  parseRequestId
} from './panelMessages';
import { registerPanel } from './panelTracker';
import { registerQueryPanel, unregisterQueryPanel } from './panelRegistry';
import { themeBodyClass } from './theme';
import { getAllWebviewStrings, t } from '../i18n/t';
import { analyzeSqlSafety } from '../safety/destructiveSql';
import type { SqlDialect } from '../db/splitSqlStatements';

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
  format?: unknown;
  columns?: unknown;
  rows?: unknown;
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
  columns: Array<{ name: string; dataType: string }>,
  schema?: string
): string {
  if (columns.length === 0 || !columns.some((column) => isBinaryDataType(column.dataType))) {
    return buildSelectAllFromTable(driver, table, schema);
  }
  const lengthFn = driver === 'mysql' ? 'LENGTH' : 'octet_length';
  const projection = columns
    .map((column) => {
      const quoted = quoteIdentifier(driver, column.name);
      return isBinaryDataType(column.dataType) ? `${lengthFn}(${quoted}) AS ${quoted}` : quoted;
    })
    .join(', ');
  return `SELECT ${projection} FROM ${quoteQualifiedName(driver, table, schema)}`;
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
    getClient: (driver: SupportedDriver) => DbClient,
    schema?: string
  ): void {
    const resolvedSchema = resolveTableSchema(connection.driver, database, schema);
    const panelKey = `${connection.id}:${database}:${resolvedSchema}:${table}`;
    const existing = activeDataPanels.get(panelKey);
    if (existing) {
      existing.panel.reveal(vscode.ViewColumn.Active);
      existing.panel.webview.postMessage({ type: 'reload', panelId: existing.panelId });
      return;
    }

    const panelId = randomUUID();
    let baseSql = buildSelectAllFromTable(connection.driver, table, resolvedSchema);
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
        bodyAttributes: `class="${themeClass}" data-table-name="${escapeAttr(table)}" data-database="${escapeAttr(database)}" data-schema="${escapeAttr(resolvedSchema)}" data-driver="${escapeAttr(connection.driver)}" data-connection-label="${escapeAttr(connection.label)}"`,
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
            runSql((options) => client.getTableStructure(options, database, table, resolvedSchema)),
            runSql((options) => client.isView(options, database, table, resolvedSchema))
          ]);
          // structure.columns carries name + dataType, so a separate
          // listColumns round-trip is unnecessary.
          columnMeta = structure.columns.map((column) => ({
            name: column.name,
            dataType: column.dataType
          }));
          baseSql = buildProjectedSelect(connection.driver, table, columnMeta, resolvedSchema);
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
            client.getTableStructure(options, database, table, resolvedSchema)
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

      if (message.type === 'exportResults') {
        await handleExportResults(message, table);
        return;
      }

      if (message.type === 'executeSql') {
        const sql = String(message.sql ?? '').trim();
        if (!sql) return;
        const sourceRequestId = parseRequestId(message.requestId);

        const safety = analyzeSqlSafety(sql, connection.driver as SqlDialect);
        if (safety.dangerous) {
          const requestId = randomUUID();
          pendingConfirms.set(requestId, { sql, sourceRequestId });
          panel.webview.postMessage({
            type: 'requestConfirm',
            panelId,
            requestId,
            sql,
            reason: safety.reason,
            findings: safety.findings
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
            columnMeta = await runSql((options) =>
              client.listColumns(options, database, table, resolvedSchema)
            );
            baseSql = buildProjectedSelect(connection.driver, table, columnMeta, resolvedSchema);
          }
          const statements = buildGridCommitStatements({
            driver: connection.driver,
            table,
            schema: resolvedSchema,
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

