import * as vscode from 'vscode';
import type { ConnectionManager } from '../config/ConnectionManager';
import type { ConnectionService } from '../db/ConnectionService';
import { createDbClient } from '../db/DbClient';
import { RedisClient } from '../db/RedisClient';
import { buildRedisKeyTree, type RedisKeyTreeNode } from '../db/redisKeyTree';
import {
  ConnectionTreeItem,
  DatabaseTreeItem,
  ErrorTreeItem,
  RedisDatabaseTreeItem,
  RedisKeyTreeItem,
  RedisNamespaceFolderTreeItem,
  TableTreeItem
} from './TreeItems';

const redisClient = new RedisClient();

function findNodeByPath(nodes: RedisKeyTreeNode[], targetPath: string): RedisKeyTreeNode | undefined {
  for (const node of nodes) {
    if (node.fullPath === targetPath) {
      return node;
    }
    if (targetPath.startsWith(node.fullPath + ':')) {
      const found = findNodeByPath(node.children, targetPath);
      if (found) return found;
    }
  }
  return undefined;
}

function convertNodeToTreeItem(
  connectionId: string,
  databaseIndex: number,
  node: RedisKeyTreeNode
): vscode.TreeItem {
  if (node.children.length > 0) {
    return new RedisNamespaceFolderTreeItem(
      connectionId,
      databaseIndex,
      node.name,
      node.fullPath,
      node.keyCount
    );
  }
  return new RedisKeyTreeItem(
    connectionId,
    databaseIndex,
    node.key ?? node.fullPath,
    node.name
  );
}

export class ConnectionsTreeProvider implements vscode.TreeDataProvider<vscode.TreeItem> {
  private readonly _onDidChangeTreeData = new vscode.EventEmitter<
    vscode.TreeItem | undefined | null | void
  >();
  readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

  constructor(
    private readonly manager: ConnectionManager,
    private readonly connectionService: ConnectionService,
    private readonly extensionUri: vscode.Uri
  ) {}

  refresh(element?: vscode.TreeItem): void {
    if (element) {
      this._onDidChangeTreeData.fire(element);
    } else {
      this._onDidChangeTreeData.fire(undefined);
    }
  }

  getTreeItem(element: vscode.TreeItem): vscode.TreeItem {
    return element;
  }

  async getChildren(element?: vscode.TreeItem): Promise<vscode.TreeItem[]> {
    if (!element) {
      const connections = await this.manager.listConnections();
      return connections.map((c) => {
        const item = new ConnectionTreeItem(c, this.extensionUri);
        if (this.connectionService.getConnectionStatus(c.id) === 'disconnected') {
          item.setDisconnected();
        }
        return item;
      });
    }

    if (element instanceof ConnectionTreeItem) {
      if (element.connection.driver === 'redis') {
        try {
          const connectionId = element.connection.id;
          const databases = await this.connectionService.getCachedSchema(
            `${connectionId}:redis:databases`,
            () =>
              this.connectionService.withRedis(connectionId, (options) =>
                redisClient.listDatabases(options)
              )
          );
          element.clearError();
          return databases.map(
            (db) => new RedisDatabaseTreeItem(connectionId, db.index, db.keysCount)
          );
        } catch (err) {
          // Never fire onDidChangeTreeData here: a refresh would re-run
          // getChildren, fail again and loop forever. Surface the failure as
          // a leaf child instead; the negative cache in SchemaCache keeps
          // retries from opening a new TCP/SSH connection on every render.
          const message = err instanceof Error ? err.message : String(err);
          element.setError(message);
          return [new ErrorTreeItem(element.connection.id, message)];
        }
      }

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
        return [new ErrorTreeItem(element.connection.id, message)];
      }
    }

    if (element instanceof RedisDatabaseTreeItem) {
      if (element.keysCount === 0) {
        return [];
      }

      try {
        const tree = await this.getRedisKeyTree(element.connectionId, element.databaseIndex);
        return tree.map((node) =>
          convertNodeToTreeItem(element.connectionId, element.databaseIndex, node)
        );
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        void vscode.window.showErrorMessage(message);
        return [];
      }
    }

    if (element instanceof RedisNamespaceFolderTreeItem) {
      try {
        const tree = await this.getRedisKeyTree(element.connectionId, element.databaseIndex);
        const targetNode = findNodeByPath(tree, element.fullPath);
        if (!targetNode) {
          return [];
        }
        return targetNode.children.map((child) =>
          convertNodeToTreeItem(element.connectionId, element.databaseIndex, child)
        );
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        void vscode.window.showErrorMessage(message);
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

  /**
   * Caches the fully built key tree (not just the raw key list) so expanding
   * a namespace folder reuses the structure instead of rebuilding it from
   * thousands of keys on every getChildren call.
   */
  private getRedisKeyTree(connectionId: string, databaseIndex: number): Promise<RedisKeyTreeNode[]> {
    const dbStr = String(databaseIndex);
    return this.connectionService.getCachedSchema(
      `${connectionId}:redis:${dbStr}:keytree`,
      async () => {
        const keys = await this.connectionService.withRedis(
          connectionId,
          (options) => redisClient.scanAllKeys(options, '*'),
          { database: dbStr }
        );
        return buildRedisKeyTree(keys);
      }
    );
  }
}
