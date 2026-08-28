import { randomUUID } from 'node:crypto';
import * as vscode from 'vscode';
import type { ConnectionConfig } from '../config/schema';
import type { ConnectionService } from '../db/ConnectionService';
import type { DbClient, DbConnectOptions, SupportedDriver } from '../db/DbClient';
import { ensureStatementLimit } from '../db/queryGuard';
import { splitSqlStatements, type SqlDialect } from '../db/splitSqlStatements';
import { rebuildSql } from '../db/sqlPagination';
import { buildUpdateCellStatement } from '../db/sqlUpdate';
import type { QueryResult } from '../db/types';
import { withTimeout } from '../db/withTimeout';
import { analyzeSqlSafety } from '../safety/destructiveSql';
import { renderWebviewHtml } from './html';
import { webviewStyles } from './assets';
import {
  escapeAttr,
  handleExportResults,
  parsePaginationOptions,
  parsePkPayload,
  parseRequestId
} from './panelMessages';
import { registerPanel } from './panelTracker';
import { registerQueryPanel, unregisterQueryPanel } from './panelRegistry';
import { runStatementsSequentially } from './runStatements';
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
  format?: unknown;
  columns?: unknown;
  rows?: unknown;
}

const lastSqlByPanelId = new Map<string, string>();
const allowedColumnsByPanelId = new Map<string, string[]>();
const activeQueryPanels = new Map<string, { panel: vscode.WebviewPanel; panelId: string }>();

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

    const panelKey = `${connection.id}:${connection.database ?? ''}`;
    if (initialSql === undefined) {
      const existing = activeQueryPanels.get(panelKey);
      if (existing) {
        existing.panel.reveal(vscode.ViewColumn.Active);
        return;
      }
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

    if (!activeQueryPanels.has(panelKey)) {
      activeQueryPanels.set(panelKey, { panel, panelId });
    }

    registerPanel(panel);
    const pendingConfirms = new Map<string, { sql: string; sourceRequestId?: string }>();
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
        try {
          const schemaContext = await connectionService.withSql(connection.id, (options) =>
            loadSchemaContext(client, options, connection.driver, connection.database?.trim())
          );
          panel.webview.postMessage({
            type: 'schemaContext',
            payload: {
              panelId,
              tables: schemaContext.tables,
              columns: schemaContext.columns
            }
          });
        } catch {
          panel.webview.postMessage({
            type: 'schemaContext',
            payload: { panelId, tables: [], columns: {} }
          });
        }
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
            requestId: pending.sourceRequestId,
            message: t('Destructive SQL execution cancelled.')
          });
          return;
        }

        await executeStatementsAndReply(
          connectionService,
          client,
          connection,
          pending.sql,
          panel.webview,
          panelId,
          pending.sourceRequestId
        );
        return;
      }

      if (message.type === 'fetchPage') {
        const requestId = parseRequestId(message.requestId);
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
          panel.webview.postMessage({ type: 'pageResult', panelId, requestId, result });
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

      if (message.type === 'updateCell') {
        await handleUpdateCell(connectionService, client, connection, panel.webview, panelId, message);
        return;
      }

      if (message.type === 'exportResults') {
        await handleExportResults(message, 'query-result');
        return;
      }

      if (message.type !== 'executeQuery') {
        return;
      }

      const sql = String(message.sql ?? '');
      const sourceRequestId = parseRequestId(message.requestId);
      const dialect = connection.driver as SqlDialect;
      const statements = splitSqlStatements(sql, dialect);
      if (statements.length === 0) {
        panel.webview.postMessage({
          type: 'queryError',
          panelId,
          requestId: sourceRequestId,
          message: t('No executable SQL statement found.')
        });
        return;
      }

      const safety = analyzeSqlSafety(sql, dialect);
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

      await executeStatementsAndReply(
        connectionService,
        client,
        connection,
        sql,
        panel.webview,
        panelId,
        sourceRequestId
      );
    });

    panel.onDidDispose(() => {
      if (activeQueryPanels.get(panelKey)?.panel === panel) {
        activeQueryPanels.delete(panelKey);
      }
      unregisterQueryPanel(panelId);
      lastSqlByPanelId.delete(panelId);
      allowedColumnsByPanelId.delete(panelId);
    });
  }
}

/**
 * Splits the SQL text and executes each statement in order (TASK-SQL-03).
 * One statement keeps the legacy single-result protocol (`queryResult`);
 * multiple statements reply with `queryResults` and one entry per statement.
 * The first failing statement aborts the rest.
 */
async function executeStatementsAndReply(
  connectionService: ConnectionService,
  client: DbClient,
  connection: ConnectionConfig,
  sql: string,
  webview: vscode.Webview,
  panelId: string,
  requestId?: string
): Promise<void> {
  const dialect = connection.driver as SqlDialect;
  const statements = splitSqlStatements(sql, dialect).map((slice) => slice.text);

  // Pagination (fetchPage -> rebuildSql) only makes sense for exactly one
  // SELECT/WITH statement; anything else must not be wrapped into a subquery.
  const single = statements.length === 1 ? statements[0]! : undefined;
  if (single !== undefined && /^\s*(select|with)\b/i.test(single)) {
    lastSqlByPanelId.set(panelId, single);
  } else {
    lastSqlByPanelId.delete(panelId);
  }

  const execute = (statement: string): Promise<QueryResult> =>
    withTimeout(
      connectionService.withSql(connection.id, (options) =>
        // Idempotent: the client-side guard recognizes this wrapper and will
        // not stack a second one.
        client.executeQuery(options, ensureStatementLimit(statement, dialect))
      ),
      30_000,
      t('Query timed out after 30s')
    );

  if (statements.length <= 1) {
    try {
      const result = await execute(single ?? sql);
      webview.postMessage({ type: 'queryResult', panelId, requestId, result });
      allowedColumnsByPanelId.set(
        panelId,
        result.columns
          .map((column) => column.name)
          .filter((columnName) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(columnName))
      );
    } catch (error) {
      webview.postMessage({
        type: 'queryError',
        panelId,
        requestId,
        message: error instanceof Error ? error.message : String(error)
      });
    }
    return;
  }

  const entries = await runStatementsSequentially(statements, execute);
  allowedColumnsByPanelId.delete(panelId);
  webview.postMessage({ type: 'queryResults', panelId, requestId, entries });
}

/**
 * Builds the single information_schema query that replaces the previous
 * per-table `listColumns` fan-out (N+1). PostgreSQL covers all user schemas
 * (TASK-PG-04); non-public tables are keyed as `schema.table` while public
 * tables keep their bare names. MySQL has one schema per database, so the
 * query stays scoped to it. Exported for tests.
 */
export function buildSchemaColumnsQuery(
  driver: SupportedDriver,
  database: string
): { sql: string; params: unknown[] } {
  if (driver === 'postgresql') {
    return {
      sql:
        "SELECT table_schema, table_name, column_name, data_type FROM information_schema.columns WHERE table_schema NOT IN ('pg_catalog', 'information_schema') ORDER BY (table_schema <> 'public'), table_schema, table_name, ordinal_position",
      params: []
    };
  }
  return {
    sql:
      'SELECT table_name, column_name, data_type FROM information_schema.columns WHERE table_schema = ? ORDER BY table_name, ordinal_position',
    params: [database]
  };
}

/**
 * Groups the flat information_schema rows into completion labels and their
 * columns. Rows carrying a non-public `table_schema` produce `schema.table`
 * labels; rows without one (MySQL, or public) keep the bare table name.
 * MySQL returns the canonical uppercase column names, PostgreSQL lowercase;
 * both are handled. Exported for tests.
 */
export function groupSchemaColumns(rows: Array<Record<string, unknown>>): {
  tables: string[];
  columns: Record<string, Array<{ name: string; dataType: string }>>;
} {
  const tables: string[] = [];
  const columns: Record<string, Array<{ name: string; dataType: string }>> = {};
  for (const row of rows) {
    const table = readSchemaField(row, 'table_name');
    const name = readSchemaField(row, 'column_name');
    if (!table || !name) {
      continue;
    }
    const schema = readSchemaField(row, 'table_schema');
    const label = schema && schema !== 'public' ? `${schema}.${table}` : table;
    let existing = columns[label];
    if (!existing) {
      existing = [];
      columns[label] = existing;
      tables.push(label);
    }
    existing.push({ name, dataType: readSchemaField(row, 'data_type') });
  }
  return { tables, columns };
}

function readSchemaField(row: Record<string, unknown>, field: string): string {
  const value = row[field] ?? row[field.toUpperCase()];
  return typeof value === 'string' ? value : value == null ? '' : String(value);
}

export async function loadSchemaContext(
  client: DbClient,
  options: DbConnectOptions,
  driver: SupportedDriver,
  database?: string
): Promise<{ tables: string[]; columns: Record<string, Array<{ name: string; dataType: string }>> }> {
  if (!database) {
    return { tables: [], columns: {} };
  }

  const columnsQuery = buildSchemaColumnsQuery(driver, database);
  const columnsResult = await client.executeQuery(options, columnsQuery.sql, columnsQuery.params);
  return groupSchemaColumns(columnsResult.rows);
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
