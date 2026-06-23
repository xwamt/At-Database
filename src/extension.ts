import * as vscode from 'vscode';
import { ConnectionManager } from './config/ConnectionManager';
import { PgClient } from './db/PgClient';
import { ConnectionsTreeProvider } from './tree/ConnectionsTreeProvider';
import { ConnectionTreeItem } from './tree/TreeItems';
import { ConnectionFormPanel } from './webview/ConnectionFormPanel';

export function activate(context: vscode.ExtensionContext): void {
  const connectionManager = new ConnectionManager(context.globalState, context.secrets);
  const pgClient = new PgClient();
  const treeProvider = new ConnectionsTreeProvider(connectionManager, pgClient);

  context.subscriptions.push(
    vscode.window.createTreeView('dbManager.connections', { treeDataProvider: treeProvider }),
    vscode.commands.registerCommand('dbManager.addConnection', () => {
      ConnectionFormPanel.open(context, connectionManager, pgClient, () => {
        treeProvider.refresh();
      });
    }),
    vscode.commands.registerCommand('dbManager.editConnection', (item?: ConnectionTreeItem) => {
      if (!item?.connection) {
        void vscode.window.showErrorMessage('Please run this command from a connection item.');
        return;
      }

      ConnectionFormPanel.open(context, connectionManager, pgClient, () => {
        treeProvider.refresh();
      }, item.connection);
    }),
    vscode.commands.registerCommand('dbManager.deleteConnection', async (item?: ConnectionTreeItem) => {
      if (!item?.connection) {
        void vscode.window.showErrorMessage('Please run this command from a connection item.');
        return;
      }

      await connectionManager.deleteConnection(item.connection.id);
      treeProvider.refresh();
    }),
    vscode.commands.registerCommand('dbManager.refresh', () => {
      treeProvider.refresh();
    })
  );
}

export function deactivate(): void {}
