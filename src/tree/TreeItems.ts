import * as vscode from 'vscode';
import type { ConnectionConfig } from '../config/schema';
import { t } from '../i18n/t';
import { driverIconUri } from './driverIcons';

export class ConnectionTreeItem extends vscode.TreeItem {
  private readonly defaultIcon: vscode.Uri;

  constructor(
    public readonly connection: ConnectionConfig,
    extensionUri: vscode.Uri
  ) {
    super(connection.label, vscode.TreeItemCollapsibleState.Collapsed);
    this.contextValue = connection.driver === 'redis' ? 'connectionRedis' : 'connection';
    this.id = `conn:${connection.id}`;
    this.defaultIcon = driverIconUri(extensionUri, connection.driver);
    this.iconPath = this.defaultIcon;
  }

  setError(message: string): void {
    this.description = message;
    this.tooltip = message;
    this.iconPath = new vscode.ThemeIcon('error');
  }

  setDisconnected(): void {
    this.description = t('disconnected');
    this.tooltip = t('SSH tunnel disconnected');
    this.iconPath = new vscode.ThemeIcon('debug-disconnect');
  }

  clearError(): void {
    this.description = undefined;
    this.tooltip = undefined;
    this.iconPath = this.defaultIcon;
  }
}

/**
 * Non-collapsible placeholder shown as the only child of a node whose load
 * failed. Rendering it instead of firing a tree refresh keeps a failing
 * connection from looping getChildren forever. Its contextValue matches no
 * menu contribution or command binding on purpose.
 */
export class ErrorTreeItem extends vscode.TreeItem {
  constructor(parentId: string, message: string) {
    super(message, vscode.TreeItemCollapsibleState.None);
    this.contextValue = 'errorItem';
    this.id = `error:${parentId}`;
    this.tooltip = message;
    this.iconPath = new vscode.ThemeIcon('error');
  }
}

export class DatabaseTreeItem extends vscode.TreeItem {
  constructor(
    public readonly connectionId: string,
    public readonly database: string
  ) {
    super(database, vscode.TreeItemCollapsibleState.Collapsed);
    this.contextValue = 'database';
    this.id = `db:${connectionId}:${database}`;
    this.iconPath = new vscode.ThemeIcon('database');
  }
}

export class SchemaTreeItem extends vscode.TreeItem {
  constructor(
    public readonly connectionId: string,
    public readonly database: string,
    public readonly schema: string
  ) {
    super(schema, vscode.TreeItemCollapsibleState.Collapsed);
    this.contextValue = 'schema';
    this.id = `schema:${connectionId}:${database}:${schema}`;
    this.iconPath = new vscode.ThemeIcon('symbol-namespace');
  }
}

export class TableTreeItem extends vscode.TreeItem {
  constructor(
    public readonly connectionId: string,
    public readonly database: string,
    public readonly table: string,
    public readonly schema?: string
  ) {
    super(table, vscode.TreeItemCollapsibleState.None);
    this.contextValue = 'table';
    // schema is part of the id: same-named tables in two schemas must not
    // collide on the TreeItem id or rendering breaks.
    this.id = `table:${connectionId}:${database}:${schema ?? ''}:${table}`;
    this.iconPath = new vscode.ThemeIcon('table');
    this.command = {
      command: 'dbManager.openTable',
      title: t('Open Table'),
      arguments: [this]
    };
  }
}

export class ViewTreeItem extends vscode.TreeItem {
  constructor(
    public readonly connectionId: string,
    public readonly database: string,
    /** Kept as `table` so command handlers treat views and tables uniformly. */
    public readonly table: string,
    public readonly schema?: string
  ) {
    super(table, vscode.TreeItemCollapsibleState.None);
    this.contextValue = 'view';
    this.id = `view:${connectionId}:${database}:${schema ?? ''}:${table}`;
    this.iconPath = new vscode.ThemeIcon('eye');
    this.command = {
      command: 'dbManager.openTable',
      title: t('Open Table'),
      arguments: [this]
    };
  }
}

export class RedisDatabaseTreeItem extends vscode.TreeItem {
  constructor(
    public readonly connectionId: string,
    public readonly databaseIndex: number,
    public readonly keysCount = 0
  ) {
    const dbName = `db${databaseIndex}`;
    super(
      dbName,
      keysCount > 0
        ? vscode.TreeItemCollapsibleState.Collapsed
        : vscode.TreeItemCollapsibleState.None
    );
    this.contextValue = 'redisDatabase';
    this.id = `redis-db:${connectionId}:${databaseIndex}`;
    this.description = `(${keysCount})`;
    this.tooltip = `${dbName} (${keysCount} keys)`;
    this.iconPath = new vscode.ThemeIcon('database');
  }
}

export class RedisNamespaceFolderTreeItem extends vscode.TreeItem {
  constructor(
    public readonly connectionId: string,
    public readonly databaseIndex: number,
    public readonly folderName: string,
    public readonly fullPath: string,
    public readonly keysCount: number
  ) {
    super(folderName, vscode.TreeItemCollapsibleState.Collapsed);
    this.contextValue = 'redisFolder';
    this.id = `redis-folder:${connectionId}:${databaseIndex}:${fullPath}`;
    this.description = `(${keysCount})`;
    this.tooltip = `${fullPath} (${keysCount} keys)`;
    this.iconPath = new vscode.ThemeIcon('folder');
  }
}

export class RedisKeysFolder extends vscode.TreeItem {
  constructor(
    public readonly connectionId: string,
    public readonly databaseIndex = 0,
    public readonly pattern = '*'
  ) {
    super(t('Keys ({pattern})', { pattern }), vscode.TreeItemCollapsibleState.Collapsed);
    this.contextValue = 'redisKeys';
    this.id = `redis-keys:${connectionId}:${databaseIndex}`;
    this.iconPath = new vscode.ThemeIcon('folder');
  }

  setError(message: string): void {
    this.description = message;
    this.tooltip = message;
    this.iconPath = new vscode.ThemeIcon('error');
  }

  clearError(): void {
    this.description = undefined;
    this.tooltip = undefined;
    this.iconPath = new vscode.ThemeIcon('folder');
  }
}

export class RedisKeyTreeItem extends vscode.TreeItem {
  constructor(
    public readonly connectionId: string,
    public readonly databaseIndex: number | string,
    public readonly key: string,
    displayName?: string
  ) {
    super(displayName ?? key, vscode.TreeItemCollapsibleState.None);
    this.contextValue = 'redisKey';
    this.id = `redis-key:${connectionId}:${databaseIndex}:${key}`;
    this.tooltip = key;
    this.iconPath = new vscode.ThemeIcon('key');
    this.command = {
      command: 'dbManager.openRedis',
      title: t('Open Redis Browser'),
      arguments: [this]
    };
  }
}
