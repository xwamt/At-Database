import { randomUUID } from 'node:crypto';
import * as vscode from 'vscode';
import type { ConnectionService } from '../db/ConnectionService';
import type { ConnectionConfig } from '../config/schema';
import type { DbClient, SupportedDriver } from '../db/DbClient';
import { renderWebviewHtml } from './html';
import { webviewStyles } from './assets';
import { registerPanel } from './panelTracker';
import { themeBodyClass } from './theme';
import { getAllWebviewStrings, t } from '../i18n/t';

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
    connectionService: ConnectionService,
    getClient: (driver: SupportedDriver) => DbClient
  ): void {
    if (connection.driver === 'redis') {
      void vscode.window.showErrorMessage(
        t('This command is only available for SQL connections.')
      );
      return;
    }

    const panelId = randomUUID();
    const panel = vscode.window.createWebviewPanel(
      'dbTableStructure',
      t('Structure: {table}', { table }),
      vscode.ViewColumn.Active,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [context.extensionUri]
      }
    );

    registerPanel(panel);
    const themeClass = themeBodyClass();

    const target = encodeURIComponent(
      JSON.stringify({
        database,
        table,
        driver: connection.driver,
        connectionLabel: connection.label
      })
    );
    panel.webview.html = renderWebviewHtml(
      panel.webview,
      {
        script: vscode.Uri.joinPath(context.extensionUri, 'dist', 'webview', 'table-structure.js'),
        styles: webviewStyles(context, 'table-structure')
      },
      {
        panelId,
        bodyAttributes: `class="${themeClass}" data-target="${target}"`,
        strings: getAllWebviewStrings()
      }
    );

    panel.webview.onDidReceiveMessage(async (message: TableStructureMessage) => {
      if (message.panelId !== panelId || message.type !== 'getTableStructure') {
        return;
      }

      try {
        const client = getClient(connection.driver);
        const structure = await connectionService.withSql(
          connection.id,
          (options) => client.getTableStructure(options, database, table),
          { database }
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
