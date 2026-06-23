import * as vscode from 'vscode';
import { ConnectionManager } from './config/ConnectionManager';
import type { ConnectionConfig } from './config/schema';
import { PgClient } from './db/PgClient';
import { ConnectionFormPanel } from './webview/ConnectionFormPanel';

export function activate(context: vscode.ExtensionContext): void {
  const connectionManager = new ConnectionManager(context.globalState, context.secrets);
  const pgClient = new PgClient();

  context.subscriptions.push(
    vscode.commands.registerCommand('dbManager.addConnection', () => {
      ConnectionFormPanel.open(context, connectionManager, pgClient, () => {});
    }),
    vscode.commands.registerCommand('dbManager.editConnection', (item?: ConnectionTreeItemLike) => {
      if (!item?.connection) {
        void vscode.window.showErrorMessage('Please run this command from a connection item.');
        return;
      }

      ConnectionFormPanel.open(context, connectionManager, pgClient, () => {}, item.connection);
    }),
    vscode.commands.registerCommand('dbManager.refresh', () => {
      void vscode.window.showInformationMessage('AT Database activated');
    })
  );
}

export function deactivate(): void {}

interface ConnectionTreeItemLike {
  connection: ConnectionConfig;
}
