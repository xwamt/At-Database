import Redis from 'ioredis';
import { Client } from 'pg';
import mysql, { type Connection } from 'mysql2/promise';
import type { ConnectionManager } from '../config/ConnectionManager';
import type { ConnectionConfig } from '../config/schema';
import type { DbConnectOptions } from './DbClient';
import type { ResolvedConnectOptions } from './resolveConnect';
import { toDriverOptions } from './resolveConnect';
import type { HostKeyStore } from '../ssh/HostKeyStore';
import type { HostKeyPrompts } from '../ssh/sshConnect';
import type { SshTunnelManager } from '../ssh/SshTunnelManager';
import { createRedis } from './RedisClient';
import { SchemaCache } from './schemaCache';
import { createNoopLogger, type Logger } from '../diagnostics/logger';
import { resolveSslOptions } from './sslOptions';

interface PooledSql {
  pg?: Client;
  mysql?: Connection;
  redis?: Redis;
  dispose(): Promise<void>;
}

export class ConnectionService {
  private readonly pool = new Map<string, PooledSql>();
  private readonly disconnected = new Set<string>();
  private readonly reconnecting = new Set<string>();
  private readonly schemaCache = new SchemaCache();

  constructor(
    private readonly manager: ConnectionManager,
    private readonly tunnelManager: SshTunnelManager,
    private readonly hostKeyStore: HostKeyStore,
    private readonly prompts: HostKeyPrompts,
    private readonly onStatusChange?: () => void,
    private readonly logger: Logger = createNoopLogger()
  ) {}

  getConnectionStatus(connectionId: string): 'ready' | 'disconnected' {
    return this.disconnected.has(connectionId) ? 'disconnected' : 'ready';
  }

  async invalidateConnection(connectionId: string): Promise<void> {
    this.schemaCache.invalidateConnection(connectionId);
    await this.disposePoolForConnection(connectionId);
    this.tunnelManager.dispose(connectionId);
    this.disconnected.delete(connectionId);
  }

  getCachedSchema<T>(key: string, loader: () => Promise<T>): Promise<T> {
    return this.schemaCache.get(key, loader);
  }

  async resolveEndpoint(config: ConnectionConfig): Promise<{ host: string; port: number }> {
    const endpoint = await this.tunnelManager.ensureTunnel(
      config,
      {
        secrets: this.manager,
        hostKeyStore: this.hostKeyStore,
        prompts: this.prompts
      },
      (connectionId) => {
        void this.handleTunnelDisconnect(connectionId);
      }
    );
    this.markReady(config.id);
    return endpoint;
  }

  async getSqlOptions(connectionId: string): Promise<ResolvedConnectOptions> {
    const config = await this.requireConfig(connectionId);
    if (config.driver === 'redis') {
      throw new Error('Not a SQL connection');
    }

    const password = await this.manager.getPassword(connectionId);
    const endpoint = await this.resolveEndpoint(config);
    return {
      config,
      password,
      resolvedHost: endpoint.host,
      resolvedPort: endpoint.port
    };
  }

  async withSql<T>(
    connectionId: string,
    fn: (driverOptions: DbConnectOptions) => Promise<T>,
    overrides?: { database?: string }
  ): Promise<T> {
    const resolved = await this.getSqlOptions(connectionId);
    const config = overrides?.database
      ? { ...resolved.config, database: overrides.database }
      : resolved.config;
    const resolvedWithDb = { ...resolved, config };
    const driverOptions = toDriverOptions(resolvedWithDb);
    await this.attachPooledClient(resolvedWithDb, driverOptions);
    return fn(driverOptions);
  }

  async getRedisOptions(connectionId: string): Promise<ResolvedConnectOptions> {
    const config = await this.requireConfig(connectionId);
    if (config.driver !== 'redis') {
      throw new Error('Not a Redis connection');
    }

    const password = await this.manager.getPassword(connectionId);
    const endpoint = await this.resolveEndpoint(config);
    return {
      config,
      password,
      resolvedHost: endpoint.host,
      resolvedPort: endpoint.port
    };
  }

  async withRedis<T>(
    connectionId: string,
    fn: (driverOptions: DbConnectOptions) => Promise<T>,
    overrides?: { database?: string }
  ): Promise<T> {
    const resolved = await this.getRedisOptions(connectionId);
    const config =
      overrides?.database !== undefined
        ? { ...resolved.config, database: overrides.database }
        : resolved.config;
    const resolvedWithDb = { ...resolved, config };
    const driverOptions = toDriverOptions(resolvedWithDb);
    await this.attachPooledRedis(resolvedWithDb, driverOptions, overrides?.database);
    return fn(driverOptions);
  }

  async getPgClient(resolved: ResolvedConnectOptions, database?: string): Promise<Client> {
    const db = database ?? resolved.config.database;
    const key = this.poolKey(resolved.config.id, db);
    const existing = this.pool.get(key);
    if (existing?.pg) {
      return existing.pg;
    }

    const client = new Client({
      host: resolved.resolvedHost,
      port: resolved.resolvedPort,
      database: db,
      user: resolved.config.username,
      password: resolved.password ?? '',
      ssl: resolveSslOptions(resolved.config),
      connectionTimeoutMillis: resolved.timeoutMs ?? 30_000
    });
    await client.connect();

    this.pool.set(key, {
      pg: client,
      dispose: async () => {
        await client.end();
      }
    });
    return client;
  }

  async getMysqlConnection(
    resolved: ResolvedConnectOptions,
    database?: string
  ): Promise<Connection> {
    const db = database ?? resolved.config.database;
    const key = this.poolKey(resolved.config.id, db);
    const existing = this.pool.get(key);
    if (existing?.mysql) {
      return existing.mysql;
    }

    const connection = await mysql.createConnection({
      host: resolved.resolvedHost,
      port: resolved.resolvedPort,
      database: db,
      user: resolved.config.username,
      password: resolved.password ?? '',
      ssl: resolveSslOptions(resolved.config),
      connectTimeout: resolved.timeoutMs ?? 30_000
    });

    this.pool.set(key, {
      mysql: connection,
      dispose: async () => {
        await connection.end();
      }
    });
    return connection;
  }

  private async attachPooledClient(
    resolved: ResolvedConnectOptions,
    driverOptions: DbConnectOptions
  ): Promise<void> {
    const database = resolved.config.database;
    if (resolved.config.driver === 'postgresql') {
      driverOptions.pgClient = await this.getPgClient(resolved, database);
      driverOptions.pooledDatabase = database;
    } else if (resolved.config.driver === 'mysql') {
      driverOptions.mysqlConnection = await this.getMysqlConnection(resolved, database);
      driverOptions.pooledDatabase = database;
    }
  }

  private async attachPooledRedis(
    resolved: ResolvedConnectOptions,
    driverOptions: DbConnectOptions,
    database?: string
  ): Promise<void> {
    const dbIndex = database ?? resolved.config.database ?? '0';
    driverOptions.redis = await this.getRedisClient(resolved, dbIndex);
    driverOptions.pooledDatabase = dbIndex;
  }

  async getRedisClient(resolved: ResolvedConnectOptions, database?: string): Promise<Redis> {
    const dbIndex = database ?? resolved.config.database ?? '0';
    const key = this.poolKey(resolved.config.id, dbIndex);
    const existing = this.pool.get(key);
    if (existing?.redis) {
      return existing.redis;
    }

    const configWithDb = { ...resolved.config, database: dbIndex };
    const client = createRedis({ ...resolved, config: configWithDb });
    await client.connect();

    this.pool.set(key, {
      redis: client,
      dispose: async () => {
        client.disconnect();
      }
    });
    return client;
  }

  private poolKey(connectionId: string, database?: string): string {
    return `${connectionId}:${database ?? ''}`;
  }

  private async requireConfig(connectionId: string): Promise<ConnectionConfig> {
    const config = await this.manager.getConnection(connectionId);
    if (!config) {
      throw new Error(`Connection not found: ${connectionId}`);
    }
    return config;
  }

  private async handleTunnelDisconnect(connectionId: string): Promise<void> {
    if (this.reconnecting.has(connectionId)) {
      return;
    }
    this.reconnecting.add(connectionId);

    try {
      await this.disposePoolForConnection(connectionId);
      this.tunnelManager.dispose(connectionId);
      try {
        const config = await this.requireConfig(connectionId);
        await this.resolveEndpoint(config);
      } catch (error) {
        this.logger.warn(`SSH tunnel reconnect failed for ${connectionId}`, error);
        this.markDisconnected(connectionId);
      }
    } finally {
      this.reconnecting.delete(connectionId);
    }
  }

  private async disposePoolForConnection(connectionId: string): Promise<void> {
    const prefix = `${connectionId}:`;
    const doomed = [...this.pool.entries()].filter(
      ([key]) => key === connectionId || key.startsWith(prefix)
    );

    for (const [key] of doomed) {
      this.pool.delete(key);
    }

    await Promise.all(
      doomed.map(async ([key, pooled]) => {
        try {
          await pooled.dispose();
        } catch (error) {
          this.logger.warn(`Failed to close pooled client ${key}`, error);
        }
      })
    );
  }

  private markDisconnected(connectionId: string): void {
    this.disconnected.add(connectionId);
    this.onStatusChange?.();
  }

  private markReady(connectionId: string): void {
    if (this.disconnected.delete(connectionId)) {
      this.onStatusChange?.();
    }
  }

  async disposeAll(): Promise<void> {
    const pooled = [...this.pool.values()];
    this.pool.clear();

    await Promise.all(
      pooled.map(async (entry) => {
        try {
          await entry.dispose();
        } catch (error) {
          this.logger.warn('Failed to close pooled client during shutdown', error);
        }
      })
    );

    this.tunnelManager.disposeAll();
  }
}
