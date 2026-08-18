import { describe, expect, it } from 'vitest';
import * as vscode from 'vscode';
import type { ConnectionConfig } from '../../src/config/schema';
import {
  ConnectionTreeItem,
  DatabaseTreeItem,
  RedisKeysFolder,
  RedisKeyTreeItem,
  TableTreeItem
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

  it('creates DatabaseTreeItem with correct id, icon and contextValue', () => {
    const item = new DatabaseTreeItem('conn-pg-1', 'public_schema');
    expect(item.label).toBe('public_schema');
    expect(item.contextValue).toBe('database');
    expect(item.id).toBe('db:conn-pg-1:public_schema');
  });

  it('creates TableTreeItem with bound openTable command', () => {
    const item = new TableTreeItem('conn-pg-1', 'public_schema', 'users');
    expect(item.label).toBe('users');
    expect(item.contextValue).toBe('table');
    expect(item.id).toBe('table:conn-pg-1:public_schema:users');
    expect(item.command?.command).toBe('dbManager.openTable');
    expect(item.command?.title).toBe('Open Table');
    expect(item.command?.arguments).toEqual([item]);
  });

  it('creates RedisKeysFolder with pattern and collapsible state', () => {
    const folder = new RedisKeysFolder('conn-redis-1', 'user:*');
    expect(folder.label).toBe('Keys (user:*)');
    expect(folder.contextValue).toBe('redisKeys');
    expect(folder.id).toBe('redis-keys:conn-redis-1');

    folder.setError('SCAN error');
    expect(folder.description).toBe('SCAN error');

    folder.clearError();
    expect(folder.description).toBeUndefined();
  });

  it('creates RedisKeyTreeItem with bound openRedis command', () => {
    const item = new RedisKeyTreeItem('conn-redis-1', 'session:abc1234');
    expect(item.label).toBe('session:abc1234');
    expect(item.contextValue).toBe('redisKey');
    expect(item.id).toBe('redis-key:conn-redis-1:session:abc1234');
    expect(item.command?.command).toBe('dbManager.openRedis');
    expect(item.command?.title).toBe('Open Redis Browser');
    expect(item.command?.arguments).toEqual([item]);
  });
});
