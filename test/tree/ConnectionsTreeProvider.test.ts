import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as vscode from 'vscode';
import type { ConnectionManager } from '../../src/config/ConnectionManager';
import type { ConnectionService } from '../../src/db/ConnectionService';
import type { ConnectionConfig } from '../../src/config/schema';
import { SchemaCache } from '../../src/db/schemaCache';
import { ConnectionsTreeProvider } from '../../src/tree/ConnectionsTreeProvider';
import {
  ConnectionTreeItem,
  DatabaseTreeItem,
  ErrorTreeItem,
  RedisDatabaseTreeItem,
  RedisKeyTreeItem,
  RedisNamespaceFolderTreeItem,
  SchemaTreeItem,
  TableTreeItem,
  ViewTreeItem
} from '../../src/tree/TreeItems';

const { mockDbClient } = vi.hoisted(() => ({
  mockDbClient: {
    listDatabases: vi.fn(),
    listSchemas: vi.fn(),
    listTables: vi.fn()
  }
}));

vi.mock('../../src/db/DbClient', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/db/DbClient')>();
  return {
    ...actual,
    createDbClient: vi.fn(() => mockDbClient)
  };
});

describe('ConnectionsTreeProvider', () => {
  const extensionUri = vscode.Uri.file('/fake/extension');

  beforeEach(() => {
    mockDbClient.listDatabases.mockReset();
    mockDbClient.listSchemas.mockReset();
    mockDbClient.listTables.mockReset();
  });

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

  const mysqlConfig: ConnectionConfig = {
    id: 'conn-mysql-1',
    label: 'Shop MySQL',
    driver: 'mysql',
    host: '127.0.0.1',
    port: 3306,
    database: 'shop',
    username: 'root',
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

  function createManagerMock(connection: ConnectionConfig = pgConfig): ConnectionManager {
    return {
      listConnections: vi.fn().mockResolvedValue([pgConfig, redisConfig]),
      getConnection: vi.fn().mockResolvedValue(connection)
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
    connection?: ConnectionConfig;
  }): {
    provider: ConnectionsTreeProvider;
    events: unknown[];
    withSql: ReturnType<typeof vi.fn>;
    withRedis: ReturnType<typeof vi.fn>;
  } {
    const { service, withSql, withRedis } = createServiceMock(overrides);
    const provider = new ConnectionsTreeProvider(
      createManagerMock(overrides.connection),
      service,
      extensionUri
    );
    const events: unknown[] = [];
    provider.onDidChangeTreeData((event) => events.push(event));
    return { provider, events, withSql, withRedis };
  }

  /** withSql stub that runs the loader callback with minimal connect options. */
  function passThroughWithSql(): ReturnType<typeof vi.fn> {
    return vi.fn(async (_id: string, fn: (options: unknown) => unknown) => fn({ config: {} }));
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
    const withRedis = vi.fn().mockResolvedValue({ keys: ['user:1', 'user:2', 'status'], truncated: false });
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

  it('appends a truncation notice at every level when the key scan hit the cap', async () => {
    const withRedis = vi.fn().mockResolvedValue({ keys: ['user:1', 'user:2', 'status'], truncated: true });
    const { provider } = createProvider({ withRedis });

    const dbChildren = await provider.getChildren(new RedisDatabaseTreeItem('conn-redis-1', 0, 3));
    expect(dbChildren).toHaveLength(3);
    const dbNotice = dbChildren[2];
    expect(dbNotice.contextValue).toBe('redisTruncatedNotice');
    expect(dbNotice.collapsibleState).toBe(vscode.TreeItemCollapsibleState.None);
    expect(dbNotice.command?.command).toBe('dbManager.openRedis');

    const folderChildren = await provider.getChildren(dbChildren[0]);
    expect(folderChildren.map((child) => child.label ?? '')).toContain('1');
    expect(folderChildren[folderChildren.length - 1].contextValue).toBe('redisTruncatedNotice');
  });

  it('returns no children and does not fire a refresh when scanning Redis keys fails', async () => {
    const withRedis = vi.fn().mockRejectedValue(new Error('scan failed'));
    const { provider, events } = createProvider({ withRedis });

    const children = await provider.getChildren(new RedisDatabaseTreeItem('conn-redis-1', 0, 3));

    expect(children).toEqual([]);
    expect(events).toHaveLength(0);
  });

  it('inserts a schema layer under postgresql databases', async () => {
    mockDbClient.listSchemas.mockResolvedValue(['public', 'sales']);
    const { provider } = createProvider({ withSql: passThroughWithSql() });

    const children = await provider.getChildren(new DatabaseTreeItem('conn-pg-1', 'analytics_db'));

    expect(children).toHaveLength(2);
    expect(children.every((child) => child instanceof SchemaTreeItem)).toBe(true);
    expect(children.map((child) => child.label)).toEqual(['public', 'sales']);
    expect(mockDbClient.listSchemas).toHaveBeenCalledWith(expect.anything(), 'analytics_db');
    expect(mockDbClient.listTables).not.toHaveBeenCalled();
  });

  it('lists schema children as tables and views tagged with the schema', async () => {
    mockDbClient.listTables.mockResolvedValue([
      { name: 'users', type: 'table' },
      { name: 'active_users', type: 'view' }
    ]);
    const { provider } = createProvider({ withSql: passThroughWithSql() });

    const children = await provider.getChildren(
      new SchemaTreeItem('conn-pg-1', 'analytics_db', 'sales')
    );

    expect(mockDbClient.listTables).toHaveBeenCalledWith(
      expect.anything(),
      'analytics_db',
      'sales'
    );
    expect(children).toHaveLength(2);
    const tableItem = children[0] as TableTreeItem;
    expect(tableItem).toBeInstanceOf(TableTreeItem);
    expect(tableItem.table).toBe('users');
    expect(tableItem.schema).toBe('sales');
    const viewItem = children[1] as ViewTreeItem;
    expect(viewItem).toBeInstanceOf(ViewTreeItem);
    expect(viewItem.table).toBe('active_users');
    expect(viewItem.schema).toBe('sales');
    expect(viewItem.contextValue).toBe('view');
  });

  it('keeps mysql flat: database children are tables and views without a schema layer', async () => {
    mockDbClient.listTables.mockResolvedValue([
      { name: 'orders', type: 'table' },
      { name: 'v_orders', type: 'view' }
    ]);
    const { provider } = createProvider({
      withSql: passThroughWithSql(),
      connection: mysqlConfig
    });

    const children = await provider.getChildren(new DatabaseTreeItem('conn-mysql-1', 'shop'));

    expect(mockDbClient.listSchemas).not.toHaveBeenCalled();
    expect(children).toHaveLength(2);
    const tableItem = children[0] as TableTreeItem;
    expect(tableItem).toBeInstanceOf(TableTreeItem);
    expect(tableItem.schema).toBeUndefined();
    expect(children[1]).toBeInstanceOf(ViewTreeItem);
  });
});
