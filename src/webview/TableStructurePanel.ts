import { randomUUID } from 'node:crypto';
import * as vscode from 'vscode';
import type { ConnectionManager } from '../config/ConnectionManager';
import type { ConnectionConfig } from '../config/schema';
import type { DbClient, SupportedDriver } from '../db/DbClient';
import { renderWebviewHtml } from './html';
import { webviewStyles } from './assets';
import { registerPanel } from './panelTracker';

interface TableStructureMessage {
  type?: string;
  panelId?: unknown;
}

export class TableStructurePanel {
  static open(
    context: vscode.ExtensionContext,
    connection: ConnectionConfig,
    database: string,
    table: string,
    manager: ConnectionManager,
    getClient: (driver: SupportedDriver) => DbClient
  ): void {
    if (connection.driver === 'redis') {
      void vscode.window.showErrorMessage(
        'Table structure is not available for Redis connections.'
      );
      return;
    }

    const panelId = randomUUID();
    const panel = vscode.window.createWebviewPanel(
      'dbTableStructure',
      `Table Structure: ${table}`,
      vscode.ViewColumn.Active,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [context.extensionUri]
      }
    );

    registerPanel(panel);

    const target = encodeURIComponent(JSON.stringify({ database, table }));
    panel.webview.html = renderWebviewHtml(
      panel.webview,
      {
        script: vscode.Uri.joinPath(context.extensionUri, 'dist', 'webview', 'table-structure.js'),
        styles: webviewStyles(context, 'table-structure')
      },
      {
        panelId,
        bodyAttributes: `data-target="${target}"`
      }
    );

    panel.webview.onDidReceiveMessage(async (message: TableStructureMessage) => {
      if (message.panelId !== panelId || message.type !== 'getTableStructure') {
        return;
      }

      try {
        const password = await manager.getPassword(connection.id);
        const client = getClient(connection.driver);
        const structure = await client.getTableStructure(
          { config: connection, password },
          database,
          table
        );
        panel.webview.postMessage({
          type: 'structureResult',
          panelId,
          payload: { database, table, structure }
        });
      } catch (error) {
        panel.webview.postMessage({
          type: 'structureResult',
          panelId,
          error: error instanceof Error ? error.message : String(error)
        });
      }
    });
  }
}
