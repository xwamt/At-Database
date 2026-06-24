import * as vscode from 'vscode';
import type { ConnectionManager } from '../config/ConnectionManager';
import type { ConnectionService } from '../db/ConnectionService';
import { createDbClient } from '../db/DbClient';
import { ConnectionTreeItem, DatabaseTreeItem, TableTreeItem } from './TreeItems';

export class ConnectionsTreeProvider implements vscode.TreeDataProvider<vscode.TreeItem> {
  private readonly _onDidChangeTreeData = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

  constructor(
    private readonly manager: ConnectionManager,
    private readonly connectionService: ConnectionService
  ) {}

  refresh(): void {
    this._onDidChangeTreeData.fire();
  }

  getTreeItem(element: vscode.TreeItem): vscode.TreeItem {
    return element;
  }

  async getChildren(element?: vscode.TreeItem): Promise<vscode.TreeItem[]> {
    if (!element) {
      const connections = await this.manager.listConnections();
      return connections.map((c) => {
        const item = new ConnectionTreeItem(c);
        if (this.connectionService.getConnectionStatus(c.id) === 'disconnected') {
          item.setDisconnected();
        }
        return item;
      });
    }
    if (element instanceof ConnectionTreeItem) {
      try {
        const connectionId = element.connection.id;
        const databases = await this.connectionService.getCachedSchema(
          `${connectionId}:databases`,
          () =>
            this.connectionService.withSql(connectionId, (options) => {
              const client = createDbClient(element.connection.driver);
              return client.listDatabases(options);
            })
        );
        element.clearError();
        return databases.map((db) => new DatabaseTreeItem(element.connection.id, db));
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        element.setError(message);
        this._onDidChangeTreeData.fire();
        return [];
      }
    }
    if (element instanceof DatabaseTreeItem) {
      const connection = await this.manager.getConnection(element.connectionId);
      if (!connection) {
        return [];
      }
      const tables = await this.connectionService.getCachedSchema(
        `${element.connectionId}:${element.database}:tables`,
        () =>
          this.connectionService.withSql(element.connectionId, (options) => {
            const client = createDbClient(connection.driver);
            return client.listTables(
              { ...options, config: { ...options.config, database: element.database } },
              element.database
            );
          })
      );
      return tables.map(
        (table) => new TableTreeItem(element.connectionId, element.database, table)
      );
    }
    return [];
  }
}
