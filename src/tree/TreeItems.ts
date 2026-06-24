import * as vscode from 'vscode';
import type { ConnectionConfig } from '../config/schema';

export class ConnectionTreeItem extends vscode.TreeItem {
  constructor(public readonly connection: ConnectionConfig) {
    super(connection.label, vscode.TreeItemCollapsibleState.Collapsed);
    this.contextValue = connection.driver === 'redis' ? 'connectionRedis' : 'connection';
    this.id = `conn:${connection.id}`;
    this.iconPath = new vscode.ThemeIcon('database');
  }

  setError(message: string): void {
    this.description = message;
    this.tooltip = message;
    this.iconPath = new vscode.ThemeIcon('error');
  }

  setDisconnected(): void {
    this.description = 'disconnected';
    this.tooltip = 'SSH tunnel disconnected';
    this.iconPath = new vscode.ThemeIcon('debug-disconnect');
  }

  clearError(): void {
    this.description = undefined;
    this.tooltip = undefined;
    this.iconPath = new vscode.ThemeIcon('database');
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
  }
}

export class TableTreeItem extends vscode.TreeItem {
  constructor(
    public readonly connectionId: string,
    public readonly database: string,
    public readonly table: string
  ) {
    super(table, vscode.TreeItemCollapsibleState.None);
    this.contextValue = 'table';
    this.id = `table:${connectionId}:${database}:${table}`;
    this.iconPath = new vscode.ThemeIcon('table');
  }
}

export class RedisKeysFolder extends vscode.TreeItem {
  constructor(
    public readonly connectionId: string,
    public readonly pattern = '*'
  ) {
    super('Keys (*)', vscode.TreeItemCollapsibleState.Collapsed);
    this.contextValue = 'redisKeys';
    this.id = `redis-keys:${connectionId}`;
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
    public readonly key: string
  ) {
    super(key, vscode.TreeItemCollapsibleState.None);
    this.contextValue = 'redisKey';
    this.id = `redis-key:${connectionId}:${key}`;
    this.iconPath = new vscode.ThemeIcon('key');
  }
}
