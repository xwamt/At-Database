import { describe, expect, it, vi } from 'vitest';
import * as vscode from 'vscode';
import type { ConnectionManager } from '../../src/config/ConnectionManager';
import type { ConnectionService } from '../../src/db/ConnectionService';
import type { ConnectionConfig } from '../../src/config/schema';
import { SchemaCache } from '../../src/db/schemaCache';
import { ConnectionsTreeProvider } from '../../src/tree/ConnectionsTreeProvider';
import {
  ConnectionTreeItem,
  ErrorTreeItem,
  RedisDatabaseTreeItem,
  RedisKeyTreeItem,
  RedisNamespaceFolderTreeItem
} from '../../src/tree/TreeItems';

describe('ConnectionsTreeProvider', () => {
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

  function createManagerMock(): ConnectionManager {
    return {
      listConnections: vi.fn().mockResolvedValue([pgConfig, redisConfig]),
      getConnection: vi.fn().mockResolvedValue(pgConfig)
    } as unknown as ConnectionManager;
  }

  function createServiceMock(overrides: {
    withSql?: ReturnType<typeof vi.fn>;
    withRedis?: ReturnType<typeof vi.fn>;
  }): { service: ConnectionService; withSql: ReturnType<typeof vi.fn>; withRedis: ReturnType<typeof vi.fn> } {
    const cache = new SchemaCache();
    const withSql = overrides.withSql ?? vi.fn();
    const withRedis = overrides.withRedis ?? vi.fn();
    const service = {
      getConnectionStatus: vi.fn().mockReturnValue('ready'),
      getCachedSchema: <T>(key: string, loader: () => Promise<T>) => cache.get(key, loader),
      withSql,
      withRedis
    } as unknown as ConnectionService;
    return { service, withSql, withRedis };
  }

  function createProvider(overrides: {
    withSql?: ReturnType<typeof vi.fn>;
    withRedis?: ReturnType<typeof vi.fn>;
  }): {
    provider: ConnectionsTreeProvider;
    events: unknown[];
    withSql: ReturnType<typeof vi.fn>;
    withRedis: ReturnType<typeof vi.fn>;
  } {
    const { service, withSql, withRedis } = createServiceMock(overrides);
    const provider = new ConnectionsTreeProvider(createManagerMock(), service, extensionUri);
    const events: unknown[] = [];
    provider.onDidChangeTreeData((event) => events.push(event));
    return { provider, events, withSql, withRedis };
  }

  it('refresh fires the given element, or undefined for a full refresh', () => {
    const { provider, events } = createProvider({});
    const item = new ConnectionTreeItem(pgConfig, extensionUri);

    provider.refresh();
    provider.refresh(item);

    expect(events).toEqual([undefined, item]);
  });

  it('returns an ErrorTreeItem without firing a refresh when a SQL connection fails to load', async () => {
    const withSql = vi.fn().mockRejectedValue(new Error('connection refused'));
    const { provider, events } = createProvider({ withSql });
    const item = new ConnectionTreeItem(pgConfig, extensionUri);

    const children = await provider.getChildren(item);

    expect(events).toHaveLength(0);
    expect(children).toHaveLength(1);
    expect(children[0]).toBeInstanceOf(ErrorTreeItem);
    expect(children[0].label).toBe('connection refused');
    expect(children[0].collapsibleState).toBe(vscode.TreeItemCollapsibleState.None);
    expect(item.description).toBe('connection refused');

    // Re-expansion within the negative-cache TTL neither dials again nor fires.
    const again = await provider.getChildren(item);
    expect(again).toHaveLength(1);
    expect(again[0]).toBeInstanceOf(ErrorTreeItem);
    expect(withSql).toHaveBeenCalledTimes(1);
    expect(events).toHaveLength(0);
  });

  it('returns an ErrorTreeItem without firing a refresh when a Redis connection fails to load', async () => {
    const withRedis = vi.fn().mockRejectedValue(new Error('ECONNREFUSED'));
    const { provider, events } = createProvider({ withRedis });
    const item = new ConnectionTreeItem(redisConfig, extensionUri);

    const children = await provider.getChildren(item);

    expect(events).toHaveLength(0);
    expect(children).toHaveLength(1);
    expect(children[0]).toBeInstanceOf(ErrorTreeItem);
    expect(item.description).toBe('ECONNREFUSED');
  });

  it('builds the Redis key tree once and serves namespace expansion from the cached tree', async () => {
    const withRedis = vi.fn().mockResolvedValue(['user:1', 'user:2', 'status']);
    const { provider, withRedis: scan } = createProvider({ withRedis });

    const dbChildren = await provider.getChildren(new RedisDatabaseTreeItem('conn-redis-1', 0, 3));
    expect(dbChildren).toHaveLength(2);
    expect(dbChildren[0]).toBeInstanceOf(RedisNamespaceFolderTreeItem);
    expect(dbChildren[0].label).toBe('user');
    expect(dbChildren[1]).toBeInstanceOf(RedisKeyTreeItem);
    expect(dbChildren[1].label).toBe('status');

    const folderChildren = await provider.getChildren(dbChildren[0]);
    expect(folderChildren.map((child) => child.label)).toEqual(['1', '2']);
    expect(folderChildren.every((child) => child instanceof RedisKeyTreeItem)).toBe(true);

    expect(scan).toHaveBeenCalledTimes(1);
  });

  it('returns no children and does not fire a refresh when scanning Redis keys fails', async () => {
    const withRedis = vi.fn().mockRejectedValue(new Error('scan failed'));
    const { provider, events } = createProvider({ withRedis });

    const children = await provider.getChildren(new RedisDatabaseTreeItem('conn-redis-1', 0, 3));

    expect(children).toEqual([]);
    expect(events).toHaveLength(0);
  });
});
