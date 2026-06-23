import { randomUUID } from 'node:crypto';
import * as vscode from 'vscode';
import type { ConnectionManager } from '../config/ConnectionManager';
import type { ConnectionConfig } from '../config/schema';
import type { DbClient, SupportedDriver } from '../db/DbClient';
import { renderWebviewHtml } from './html';
import { registerPanel } from './panelTracker';
import { registerQueryPanel, unregisterQueryPanel } from './panelRegistry';

interface QueryMessage {
  type?: string;
  panelId?: unknown;
  sql?: unknown;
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
      if (message.type !== 'executeQuery') {
        return;
      }
      if (message.panelId !== panelId) {
        return;
      }

      const sql = String(message.sql ?? '');
      const password = await manager.getPassword(connection.id);
      const client = getClient(connection.driver);
      try {
        const result = await client.executeQuery({ config: connection, password }, sql);
        panel.webview.postMessage({ type: 'queryResult', panelId, result });
      } catch (error) {
        panel.webview.postMessage({
          type: 'queryError',
          panelId,
          message: error instanceof Error ? error.message : String(error)
        });
      }
    });

    panel.onDidDispose(() => unregisterQueryPanel(panelId));
  }
}

function escapeAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}
