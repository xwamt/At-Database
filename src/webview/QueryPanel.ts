import { randomUUID } from 'node:crypto';
import * as vscode from 'vscode';
import type { ConnectionManager } from '../config/ConnectionManager';
import type { ConnectionConfig } from '../config/schema';
import type { DbClient, SupportedDriver } from '../db/DbClient';
import { analyzeSqlSafety } from '../safety/destructiveSql';
import { renderWebviewHtml } from './html';
import { registerPanel } from './panelTracker';
import { registerQueryPanel, unregisterQueryPanel } from './panelRegistry';

interface QueryMessage {
  type?: string;
  panelId?: unknown;
  sql?: unknown;
  requestId?: unknown;
  approved?: unknown;
}

export class QueryPanel {
  static open(
    context: vscode.ExtensionContext,
    connection: ConnectionConfig,
    manager: ConnectionManager,
    getClient: (driver: SupportedDriver) => DbClient,
    initialSql?: string
  ): void {
    const panelId = randomUUID();
    try {
      registerQueryPanel(panelId, connection);
    } catch (error) {
      if (error instanceof Error && error.message === 'MAX_PANELS') {
        void vscode.window.showWarningMessage(
          'AT Database supports up to 8 query panels. Close an existing query tab and try again.'
        );
        return;
      }
      throw error;
    }

    const panel = vscode.window.createWebviewPanel(
      'dbQuery',
      `Query: ${connection.label}`,
      vscode.ViewColumn.One,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [context.extensionUri]
      }
    );

    registerPanel(panel);
    const pendingConfirms = new Map<string, { sql: string }>();

    const escapedInitialSql = escapeAttr(initialSql ?? 'SELECT 1');

    panel.webview.html = renderWebviewHtml(
      panel.webview,
      {
        script: vscode.Uri.joinPath(context.extensionUri, 'dist', 'webview', 'query-workspace.js'),
        style: vscode.Uri.joinPath(context.extensionUri, 'webview', 'theme', 'ide-variables.css')
      },
      {
        panelId,
        bodyAttributes: `data-initial-sql="${escapedInitialSql}"`
      }
    );

    panel.webview.onDidReceiveMessage(async (message: QueryMessage) => {
      if (message.panelId !== panelId) {
        return;
      }

      const password = await manager.getPassword(connection.id);
      const client = getClient(connection.driver);

      if (message.type === 'ready') {
        const schemaContext = await loadSchemaContext(client, connection, password);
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
            message: 'Destructive SQL execution cancelled.'
          });
          return;
        }

        await executeAndReply(client, connection, password, pending.sql, panel.webview, panelId);
        return;
      }

      if (message.type !== 'executeQuery') {
        return;
      }

      const sql = String(message.sql ?? '');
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

      await executeAndReply(client, connection, password, sql, panel.webview, panelId);
    });

    panel.onDidDispose(() => unregisterQueryPanel(panelId));
  }
}

async function executeAndReply(
  client: DbClient,
  connection: ConnectionConfig,
  password: string | undefined,
  sql: string,
  webview: vscode.Webview,
  panelId: string
): Promise<void> {
  try {
    const result = await client.executeQuery({ config: connection, password }, sql);
    webview.postMessage({ type: 'queryResult', panelId, result });
  } catch (error) {
    webview.postMessage({
      type: 'queryError',
      panelId,
      message: error instanceof Error ? error.message : String(error)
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

async function loadSchemaContext(
  client: DbClient,
  connection: ConnectionConfig,
  password?: string
): Promise<{ tables: string[]; columns: Record<string, Array<{ name: string; dataType: string }>> }> {
  const database = connection.database?.trim();
  if (!database) {
    return { tables: [], columns: {} };
  }

  const options = { config: connection, password };
  const tables = await client.listTables(options, database);
  const columns = Object.fromEntries(
    await Promise.all(
      tables.map(async (table) => [table, await client.listColumns(options, database, table)] as const)
    )
  );
  return { tables, columns };
}
