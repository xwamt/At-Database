import { randomUUID } from 'node:crypto';
import * as vscode from 'vscode';
import type { ConnectionConfig } from '../config/schema';
import type { ConnectionService } from '../db/ConnectionService';
import type { DbClient, DbConnectOptions, SupportedDriver } from '../db/DbClient';
import { rebuildSql, type RebuildSqlOptions } from '../db/sqlPagination';
import { buildUpdateCellStatement } from '../db/sqlUpdate';
import type { QueryResult } from '../db/types';
import { withTimeout } from '../db/withTimeout';
import { analyzeSqlSafety } from '../safety/destructiveSql';
import { renderWebviewHtml } from './html';
import { webviewStyles } from './assets';
import { registerPanel } from './panelTracker';
import { registerQueryPanel, unregisterQueryPanel } from './panelRegistry';
import { themeBodyClass } from './theme';
import { getAllWebviewStrings, t } from '../i18n/t';

interface QueryMessage {
  type?: string;
  panelId?: unknown;
  sql?: unknown;
  table?: unknown;
  pk?: unknown;
  column?: unknown;
  value?: unknown;
  requestId?: unknown;
  approved?: unknown;
  offset?: unknown;
  limit?: unknown;
  sort?: unknown;
  filter?: unknown;
}

interface SortPayload {
  column: string;
  dir: 'asc' | 'desc';
}

interface FilterPayload {
  column: string;
  value: string;
}

const lastSqlByPanelId = new Map<string, string>();
const allowedColumnsByPanelId = new Map<string, string[]>();

export class QueryPanel {
  static open(
    context: vscode.ExtensionContext,
    connection: ConnectionConfig,
    connectionService: ConnectionService,
    getClient: (driver: SupportedDriver) => DbClient,
    initialSql?: string
  ): void {
    if (connection.driver === 'redis') {
      void vscode.window.showErrorMessage(
        t('This command is only available for SQL connections.')
      );
      return;
    }

    const panelId = randomUUID();
    try {
      registerQueryPanel(panelId, connection);
    } catch (error) {
      if (error instanceof Error && error.message === 'MAX_PANELS') {
        void vscode.window.showWarningMessage(
          t('AT Database supports up to 8 query panels. Close an existing query tab and try again.')
        );
        return;
      }
      throw error;
    }

    const panel = vscode.window.createWebviewPanel(
      'dbQuery',
      t('Query: {label}', { label: connection.label }),
      vscode.ViewColumn.One,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [context.extensionUri]
      }
    );

    registerPanel(panel);
    const pendingConfirms = new Map<string, { sql: string }>();
    const client = getClient(connection.driver);

    const escapedInitialSql = escapeAttr(initialSql ?? 'SELECT 1');
    const themeClass = themeBodyClass();

    panel.webview.html = renderWebviewHtml(
      panel.webview,
      {
        script: vscode.Uri.joinPath(context.extensionUri, 'dist', 'webview', 'query-workspace.js'),
        styles: webviewStyles(context, 'query-workspace')
      },
      {
        panelId,
        bodyAttributes: `class="${themeClass}" data-initial-sql="${escapedInitialSql}"`,
        strings: getAllWebviewStrings()
      }
    );

    panel.webview.onDidReceiveMessage(async (message: QueryMessage) => {
      if (message.panelId !== panelId) {
        return;
      }

      if (message.type === 'ready') {
        const schemaContext = await connectionService.withSql(connection.id, (options) =>
          loadSchemaContext(client, options, connection.database?.trim())
        );
        panel.webview.postMessage({
          type: 'schemaContext',
          payload: {
            panelId,
            tables: schemaContext.tables,
            columns: schemaContext.columns
          }
        });
        return;
      }

      if (message.type === 'confirmDestructive') {
        const requestId = String(message.requestId ?? '');
        const approved = message.approved === true;
        const pending = pendingConfirms.get(requestId);
        if (!pending) {
          return;
        }

        pendingConfirms.delete(requestId);
        if (!approved) {
          panel.webview.postMessage({
            type: 'queryError',
            panelId,
            message: t('Destructive SQL execution cancelled.')
          });
          return;
        }

        const result = await executeAndReply(
          connectionService,
          client,
          connection,
          pending.sql,
          panel.webview,
          panelId
        );
        if (result) {
          allowedColumnsByPanelId.set(
            panelId,
            result.columns
              .map((column) => column.name)
              .filter((columnName) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(columnName))
          );
        }
        return;
      }

      if (message.type === 'fetchPage') {
        try {
          const baseSql = lastSqlByPanelId.get(panelId) ?? initialSql ?? 'SELECT 1';
          const allowedColumns = allowedColumnsByPanelId.get(panelId) ?? [];
          const page = rebuildSql(
            connection.driver,
            baseSql,
            parsePaginationOptions(message),
            allowedColumns
          );
          const result = await withTimeout(
            connectionService.withSql(connection.id, (options) =>
              client.executeQuery(options, page.sql, page.params)
            ),
            30_000,
            t('Query timed out after 30s')
          );
          panel.webview.postMessage({ type: 'pageResult', panelId, result });
        } catch (error) {
          panel.webview.postMessage({
            type: 'queryError',
            panelId,
            message: error instanceof Error ? error.message : String(error)
          });
        }
        return;
      }

      if (message.type === 'updateCell') {
        await handleUpdateCell(connectionService, client, connection, panel.webview, panelId, message);
        return;
      }

      if (message.type !== 'executeQuery') {
        return;
      }

      const sql = String(message.sql ?? '');
      lastSqlByPanelId.set(panelId, sql);
      const safety = analyzeSqlSafety(sql);
      if (safety.dangerous) {
        const requestId = randomUUID();
        pendingConfirms.set(requestId, { sql });
        panel.webview.postMessage({
          type: 'requestConfirm',
          panelId,
          requestId,
          sql,
          reason: safety.reason
        });
        return;
      }

      const result = await executeAndReply(
        connectionService,
        client,
        connection,
        sql,
        panel.webview,
        panelId
      );
      if (result) {
        allowedColumnsByPanelId.set(
          panelId,
          result.columns
            .map((column) => column.name)
            .filter((columnName) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(columnName))
        );
      }
    });

    panel.onDidDispose(() => {
      unregisterQueryPanel(panelId);
      lastSqlByPanelId.delete(panelId);
      allowedColumnsByPanelId.delete(panelId);
    });
  }
}

async function executeAndReply(
  connectionService: ConnectionService,
  client: DbClient,
  connection: ConnectionConfig,
  sql: string,
  webview: vscode.Webview,
  panelId: string
): Promise<QueryResult | undefined> {
  try {
    const result = await withTimeout(
      connectionService.withSql(connection.id, (options) =>
        client.executeQuery(options, sql)
      ),
      30_000,
      t('Query timed out after 30s')
    );
    webview.postMessage({ type: 'queryResult', panelId, result });
    return result;
  } catch (error) {
    webview.postMessage({
      type: 'queryError',
      panelId,
      message: error instanceof Error ? error.message : String(error)
    });
    return undefined;
  }
}

function escapeAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

async function loadSchemaContext(
  client: DbClient,
  options: DbConnectOptions,
  database?: string
): Promise<{ tables: string[]; columns: Record<string, Array<{ name: string; dataType: string }>> }> {
  if (!database) {
    return { tables: [], columns: {} };
  }

  const tables = await client.listTables(options, database);
  const columns = Object.fromEntries(
    await Promise.all(
      tables.map(async (table) => [table, await client.listColumns(options, database, table)] as const)
    )
  );
  return { tables, columns };
}

function parsePaginationOptions(message: QueryMessage): RebuildSqlOptions {
  return {
    offset: Number(message.offset ?? 0),
    limit: Number(message.limit ?? 50),
    sort: parseSort(message.sort),
    filter: parseFilter(message.filter)
  };
}

function parseSort(payload: unknown): SortPayload | undefined {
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
  return {
    column: sortPayload.column,
    dir: sortPayload.dir
  };
}

function parseFilter(payload: unknown): FilterPayload | undefined {
  if (!payload || typeof payload !== 'object') {
    return undefined;
  }
  const filterPayload = payload as { column?: unknown; value?: unknown };
  if (typeof filterPayload.column !== 'string') {
    return undefined;
  }
  if (typeof filterPayload.value !== 'string') {
    return undefined;
  }
  return {
    column: filterPayload.column,
    value: filterPayload.value
  };
}

async function handleUpdateCell(
  connectionService: ConnectionService,
  client: DbClient,
  connection: ConnectionConfig,
  webview: vscode.Webview,
  panelId: string,
  message: QueryMessage
): Promise<void> {
  const requestId = String(message.requestId ?? '');
  try {
    const table = String(message.table ?? '').trim();
    const column = String(message.column ?? '').trim();
    const database = connection.database?.trim();
    if (!database) {
      throw new Error('Connection database is required for inline editing');
    }
    if (!table) {
      throw new Error('Table name is required');
    }

    const pk = parsePkPayload(message.pk);
    const affectedRows = await connectionService.withSql(connection.id, async (options) => {
      const columns = await client.listColumns(options, database, table);
      const statement = buildUpdateCellStatement({
        driver: connection.driver,
        table,
        column,
        value: message.value,
        pk,
        allowedColumns: columns.map((entry) => entry.name)
      });

      return client.executeUpdate(options, statement.sql, statement.params);
    });

    webview.postMessage({
      type: 'cellUpdated',
      panelId,
      requestId,
      table,
      column,
      value: message.value,
      affectedRows
    });
  } catch (error) {
    webview.postMessage({
      type: 'cellError',
      panelId,
      requestId,
      message: error instanceof Error ? error.message : String(error)
    });
  }
}

function parsePkPayload(payload: unknown): Record<string, unknown> {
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
