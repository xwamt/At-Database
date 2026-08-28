import { describe, expect, it } from 'vitest';
import * as vscode from 'vscode';
import type { ConnectionConfig } from '../../src/config/schema';
import {
  ConnectionTreeItem,
  DatabaseTreeItem,
  ErrorTreeItem,
  RedisDatabaseTreeItem,
  RedisKeysFolder,
  RedisKeyTreeItem,
  RedisNamespaceFolderTreeItem,
  SchemaTreeItem,
  TableTreeItem,
  ViewTreeItem
} from '../../src/tree/TreeItems';

describe('TreeItems and Context Menus', () => {
  const extensionUri = vscode.Uri.file('/fake/extension');

  const pgConfig: ConnectionConfig = {
    id: 'conn-pg-1',
    label: 'Production PG',
    driver: 'postgresql',
    host: '127.0.0.1',
    port: 5432,
    database: 'analytics_db',
    username: 'postgres',
    ssl: false,
    sslAllowInvalidCert: false
  };

  const redisConfig: ConnectionConfig = {
    id: 'conn-redis-1',
    label: 'Cache Redis',
    driver: 'redis',
    host: '127.0.0.1',
    port: 6379,
    database: '0',
    ssl: false,
    sslAllowInvalidCert: false
  };

  it('creates ConnectionTreeItem with appropriate contextValue and icons', () => {
    const pgItem = new ConnectionTreeItem(pgConfig, extensionUri);
    expect(pgItem.label).toBe('Production PG');
    expect(pgItem.contextValue).toBe('connection');
    expect(pgItem.id).toBe('conn:conn-pg-1');

    const redisItem = new ConnectionTreeItem(redisConfig, extensionUri);
    expect(redisItem.label).toBe('Cache Redis');
    expect(redisItem.contextValue).toBe('connectionRedis');
    expect(redisItem.id).toBe('conn:conn-redis-1');
  });

  it('handles disconnected and error states on ConnectionTreeItem', () => {
    const item = new ConnectionTreeItem(pgConfig, extensionUri);

    item.setDisconnected();
    expect(item.description).toBe('disconnected');
    expect(item.tooltip).toBe('SSH tunnel disconnected');

    item.setError('Connection timeout');
    expect(item.description).toBe('Connection timeout');
    expect(item.tooltip).toBe('Connection timeout');

    item.clearError();
    expect(item.description).toBeUndefined();
    expect(item.tooltip).toBeUndefined();
  });

  it('creates ErrorTreeItem as a non-collapsible placeholder without a command', () => {
    const item = new ErrorTreeItem('conn-pg-1', 'connection refused');
    expect(item.label).toBe('connection refused');
    expect(item.tooltip).toBe('connection refused');
    expect(item.contextValue).toBe('errorItem');
    expect(item.id).toBe('error:conn-pg-1');
    expect(item.collapsibleState).toBe(vscode.TreeItemCollapsibleState.None);
    expect(item.command).toBeUndefined();
  });

  it('creates DatabaseTreeItem with correct id, icon and contextValue', () => {
    const item = new DatabaseTreeItem('conn-pg-1', 'public_schema');
    expect(item.label).toBe('public_schema');
    expect(item.contextValue).toBe('database');
    expect(item.id).toBe('db:conn-pg-1:public_schema');
  });

  it('creates TableTreeItem with bound openTable command', () => {
    const item = new TableTreeItem('conn-pg-1', 'analytics_db', 'users');
    expect(item.label).toBe('users');
    expect(item.contextValue).toBe('table');
    expect(item.id).toBe('table:conn-pg-1:analytics_db::users');
    expect(item.schema).toBeUndefined();
    expect(item.command?.command).toBe('dbManager.openTable');
    expect(item.command?.title).toBe('Open Table');
    expect(item.command?.arguments).toEqual([item]);
  });

  it('keeps same-named tables in different schemas distinct via the id', () => {
    const salesItem = new TableTreeItem('conn-pg-1', 'analytics_db', 'users', 'sales');
    const hrItem = new TableTreeItem('conn-pg-1', 'analytics_db', 'users', 'hr');
    expect(salesItem.schema).toBe('sales');
    expect(salesItem.id).toBe('table:conn-pg-1:analytics_db:sales:users');
    expect(hrItem.id).toBe('table:conn-pg-1:analytics_db:hr:users');
    expect(salesItem.id).not.toBe(hrItem.id);
  });

  it('creates SchemaTreeItem as a collapsible schema node', () => {
    const item = new SchemaTreeItem('conn-pg-1', 'analytics_db', 'sales');
    expect(item.label).toBe('sales');
    expect(item.contextValue).toBe('schema');
    expect(item.id).toBe('schema:conn-pg-1:analytics_db:sales');
    expect(item.collapsibleState).toBe(vscode.TreeItemCollapsibleState.Collapsed);
    expect(item.command).toBeUndefined();
  });

  it('creates ViewTreeItem with view contextValue and the same openTable command', () => {
    const item = new ViewTreeItem('conn-pg-1', 'analytics_db', 'active_users', 'sales');
    expect(item.label).toBe('active_users');
    expect(item.contextValue).toBe('view');
    expect(item.id).toBe('view:conn-pg-1:analytics_db:sales:active_users');
    expect(item.table).toBe('active_users');
    expect(item.schema).toBe('sales');
    expect(item.command?.command).toBe('dbManager.openTable');
    expect(item.command?.arguments).toEqual([item]);
  });

  it('creates RedisDatabaseTreeItem with database index and key counts', () => {
    const item = new RedisDatabaseTreeItem('conn-redis-1', 0, 307);
    expect(item.label).toBe('db0');
    expect(item.contextValue).toBe('redisDatabase');
    expect(item.id).toBe('redis-db:conn-redis-1:0');
    expect(item.description).toBe('(307)');
    expect(item.tooltip).toBe('db0 (307 keys)');
    expect(item.collapsibleState).toBe(vscode.TreeItemCollapsibleState.Collapsed);

    const emptyItem = new RedisDatabaseTreeItem('conn-redis-1', 1, 0);
    expect(emptyItem.collapsibleState).toBe(vscode.TreeItemCollapsibleState.None);
  });

  it('creates RedisNamespaceFolderTreeItem with key counts', () => {
    const folder = new RedisNamespaceFolderTreeItem('conn-redis-1', 0, 'login_tokens', 'login_tokens', 40);
    expect(folder.label).toBe('login_tokens');
    expect(folder.contextValue).toBe('redisFolder');
    expect(folder.id).toBe('redis-folder:conn-redis-1:0:login_tokens');
    expect(folder.description).toBe('(40)');
  });

  it('creates RedisKeysFolder with pattern and collapsible state', () => {
    const folder = new RedisKeysFolder('conn-redis-1', 0, 'user:*');
    expect(folder.label).toBe('Keys (user:*)');
    expect(folder.contextValue).toBe('redisKeys');
    expect(folder.id).toBe('redis-keys:conn-redis-1:0');

    folder.setError('SCAN error');
    expect(folder.description).toBe('SCAN error');

    folder.clearError();
    expect(folder.description).toBeUndefined();
  });

  it('creates RedisKeyTreeItem with bound openRedis command', () => {
    const item = new RedisKeyTreeItem('conn-redis-1', 0, 'session:abc1234');
    expect(item.label).toBe('session:abc1234');
    expect(item.contextValue).toBe('redisKey');
    expect(item.id).toBe('redis-key:conn-redis-1:0:session:abc1234');
    expect(item.command?.command).toBe('dbManager.openRedis');
    expect(item.command?.title).toBe('Open Redis Browser');
    expect(item.command?.arguments).toEqual([item]);
  });
});
