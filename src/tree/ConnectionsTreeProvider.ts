import * as vscode from 'vscode';
import type { ConnectionManager } from '../config/ConnectionManager';
import { createDbClient } from '../db/DbClient';
import { toDriverOptions } from '../db/resolveConnect';
import type { HostKeyStore } from '../ssh/HostKeyStore';
import type { SshTunnelManager } from '../ssh/SshTunnelManager';
import { ConnectionTreeItem, DatabaseTreeItem, TableTreeItem } from './TreeItems';

export class ConnectionsTreeProvider implements vscode.TreeDataProvider<vscode.TreeItem> {
  private readonly _onDidChangeTreeData = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

  constructor(
    private readonly manager: ConnectionManager,
    private readonly tunnelManager: SshTunnelManager,
    private readonly hostKeyStore: HostKeyStore,
    private readonly promptTrust: (fingerprint: string) => Promise<boolean>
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
      try {
        const password = await this.manager.getPassword(element.connection.id);
        const tunnel = await this.tunnelManager.ensureTunnel(element.connection, {
          secrets: {
            getSshPassword: (id) => this.manager.getSshPassword(id),
            getSshPassphrase: (id) => this.manager.getSshPassphrase(id)
          },
          hostKeyStore: this.hostKeyStore,
          promptTrust: this.promptTrust
        });
        const client = createDbClient(element.connection.driver);
        const options = toDriverOptions({
          config: element.connection,
          password,
          resolvedHost: tunnel.host,
          resolvedPort: tunnel.port
        });
        const databases = await client.listDatabases(options);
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
