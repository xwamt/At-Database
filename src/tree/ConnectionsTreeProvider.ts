import * as vscode from 'vscode';
import type { ConnectionManager } from '../config/ConnectionManager';
import { createDbClient } from '../db/DbClient';
import { ConnectionTreeItem, DatabaseTreeItem, TableTreeItem } from './TreeItems';

export class ConnectionsTreeProvider implements vscode.TreeDataProvider<vscode.TreeItem> {
  private readonly _onDidChangeTreeData = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

  constructor(
    private readonly manager: ConnectionManager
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
      return connections.map((c) => new ConnectionTreeItem(c));
    }
    if (element instanceof ConnectionTreeItem) {
      const password = await this.manager.getPassword(element.connection.id);
      const client = createDbClient(element.connection.driver);
      const databases = await client.listDatabases({ config: element.connection, password });
      return databases.map((db) => new DatabaseTreeItem(element.connection.id, db));
    }
    if (element instanceof DatabaseTreeItem) {
      const connection = await this.manager.getConnection(element.connectionId);
      if (!connection) {
        return [];
      }
      const password = await this.manager.getPassword(connection.id);
      const client = createDbClient(connection.driver);
      const tables = await client.listTables(
        { config: connection, password },
        element.database
      );
      return tables.map(
        (table) => new TableTreeItem(element.connectionId, element.database, table)
      );
    }
    return [];
  }
}
