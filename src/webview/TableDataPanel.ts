import { randomUUID } from 'node:crypto';
import * as vscode from 'vscode';
import type { ConnectionConfig } from '../config/schema';
import type { ConnectionService } from '../db/ConnectionService';
import type { DbClient, DbConnectOptions, SupportedDriver } from '../db/DbClient';
import { buildGridCommitStatements, type PendingGridChange } from '../db/buildGridCommitStatements';
import { enrichQueryResult } from '../db/enrichResult';
import { rebuildSql, type RebuildSqlOptions } from '../db/sqlPagination';
import { buildSelectAllFromTable } from '../db/sqlIdentifiers';
import { resolveTableSchema } from '../db/driverTableContext';
import { isBinaryDataType, resolveTableEditability } from '../db/tableMeta';
import { withTimeout } from '../db/withTimeout';
import { renderWebviewHtml } from './html';
import { webviewStyles } from './assets';
import { registerPanel } from './panelTracker';
import { registerQueryPanel, unregisterQueryPanel } from './panelRegistry';
import { themeBodyClass } from './theme';

interface TableDataMessage {
  type?: string;
  panelId?: unknown;
  offset?: unknown;
  limit?: unknown;
  sort?: unknown;
  filter?: unknown;
  changes?: unknown;
}

interface TableMetaPayload {
  editable: boolean;
  primaryKeyColumns: string[];
  readOnlyColumns: string[];
  reason?: string;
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
    const panelId = randomUUID();
    const baseSql = buildSelectAllFromTable(connection.driver, table);
    const schema = resolveTableSchema(connection.driver, database);
    let columnMeta: Array<{ name: string; dataType: string }> = [];
    let tableMeta: TableMetaPayload = {
      editable: false,
      primaryKeyColumns: [],
      readOnlyColumns: []
    };

    const runSql = <T>(fn: (options: DbConnectOptions) => Promise<T>): Promise<T> =>
      withTimeout(
        connectionService.withSql(connection.id, fn, { database }),
        30_000,
        'Query timed out after 30s'
      );

    try {
      registerQueryPanel(panelId, connection);
    } catch (error) {
      if (error instanceof Error && error.message === 'MAX_PANELS') {
        void vscode.window.showWarningMessage(
          'AT Database supports up to 8 query panels. Close an existing tab and try again.'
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
        bodyAttributes: `class="${themeClass}" data-table-name="${escapeAttr(table)}" data-database="${escapeAttr(database)}" data-schema="${escapeAttr(schema)}" data-driver="${escapeAttr(connection.driver)}" data-connection-label="${escapeAttr(connection.label)}"`
      }
    );

    panel.webview.onDidReceiveMessage(async (message: TableDataMessage) => {
      if (message.panelId !== panelId) {
        return;
      }

      const client = getClient(connection.driver);

      if (message.type === 'ready' || message.type === 'reload') {
        try {
          if (columnMeta.length === 0) {
            columnMeta = await runSql((options) => client.listColumns(options, database, table));
          }
          const structure = await runSql((options) =>
            client.getTableStructure(options, database, table)
          );
          const isView = await runSql((options) => client.isView(options, database, table));
          const editability = resolveTableEditability({ structure, isView });
          tableMeta = {
            editable: editability.editable,
            primaryKeyColumns: editability.primaryKeyColumns,
            readOnlyColumns: structure.columns
              .filter((column) => isBinaryDataType(column.dataType))
              .map((column) => column.name),
            reason: editability.reason
          };
          const result = enrichQueryResult(
            await runSql((options) => client.executeQuery(options, `${baseSql} LIMIT 50`)),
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

      if (message.type === 'fetchPage') {
        try {
          const page = rebuildSql(
            connection.driver,
            baseSql,
            parsePaginationOptions(message),
            columnMeta.map((column) => column.name)
          );
          const result = enrichQueryResult(
            await runSql((options) => client.executeQuery(options, page.sql, page.params)),
            columnMeta
          );
          panel.webview.postMessage({ type: 'pageResult', panelId, result, tableMeta });
        } catch (error) {
          panel.webview.postMessage({
            type: 'queryError',
            panelId,
            message: error instanceof Error ? error.message : String(error)
          });
        }
        return;
      }

      if (message.type === 'commit') {
        try {
          if (columnMeta.length === 0) {
            columnMeta = await runSql((options) => client.listColumns(options, database, table));
          }
          const statements = buildGridCommitStatements({
            driver: connection.driver,
            table,
            changes: parseGridChanges(message.changes),
            allowedColumns: columnMeta.map((column) => column.name)
          });
          await runSql((options) => client.executeTransaction(options, statements));
          const result = enrichQueryResult(
            await runSql((options) => client.executeQuery(options, `${baseSql} LIMIT 50`)),
            columnMeta
          );
          panel.webview.postMessage({ type: 'queryResult', panelId, result, tableMeta });
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          void vscode.window.showErrorMessage(`Commit failed: ${message}`);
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
      unregisterQueryPanel(panelId);
    });
  }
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
    filter: parseFilter(message.filter)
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
