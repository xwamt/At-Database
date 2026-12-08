import type Redis from 'ioredis';
import type { Pool as PgPool } from 'pg';
import type { Pool as MysqlPool } from 'mysql2/promise';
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
  pg?: PgPool;
  mysql?: MysqlPool;
  redis?: Redis;
  dispose(): Promise<void>;
}

export class ConnectionService {
  private readonly pool = new Map<string, PooledSql>();
  /** In-flight pool creations keyed like `pool`, so concurrent first connections dedupe. */
  private readonly pendingPool = new Map<string, Promise<PooledSql>>();
  private readonly disconnected = new Set<string>();
  private readonly reconnecting = new Set<string>();
  private schemaCache = new SchemaCache();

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

  /** Pure-memory list of connection IDs with an active non-disconnected pool. */
  getConnectedConnectionIds(): string[] {
    return [...this.pool.keys()].filter((id) => !this.disconnected.has(id));
  }

  async invalidateConnection(connectionId: string): Promise<void> {
    this.schemaCache.invalidateConnection(connectionId);
    await this.disposePoolForConnection(connectionId);
    this.tunnelManager.dispose(connectionId);
    this.disconnected.delete(connectionId);
  }

  clearSchemaCache(): void {
    this.schemaCache = new SchemaCache();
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

  async getPgClient(resolved: ResolvedConnectOptions, database?: string): Promise<PgPool> {
    const db = database ?? resolved.config.database;
    const key = this.poolKey(resolved.config.id, db);
    const pooled = await this.getOrCreatePooled(key, async () => {
      const { Pool } = await import('pg');
      const pool = new Pool({
        host: resolved.resolvedHost,
        port: resolved.resolvedPort,
        database: db,
        user: resolved.config.username,
        password: resolved.password ?? '',
        ssl: resolveSslOptions(resolved.config),
        connectionTimeoutMillis: resolved.timeoutMs ?? 30_000,
        max: 4,
        idleTimeoutMillis: 60_000,
        allowExitOnIdle: true,
        statement_timeout: 30_000
      });
      pool.on('error', (error) => {
        this.logger.warn(`PostgreSQL pool error for ${key}`, error);
        this.evictPooled(key, (entry) => entry.pg === pool);
      });
      // Health check: surface auth/connectivity errors on first use, like the
      // previous eager `client.connect()` did.
      await pool.query('SELECT 1');
      return {
        pg: pool,
        dispose: async () => {
          await pool.end();
        }
      };
    });
    if (!pooled.pg) {
      throw new Error(`Pooled entry for ${key} is not a PostgreSQL pool`);
    }
    return pooled.pg;
  }

  async getMysqlConnection(
    resolved: ResolvedConnectOptions,
    database?: string
  ): Promise<MysqlPool> {
    const db = database ?? resolved.config.database;
    const key = this.poolKey(resolved.config.id, db);
    const pooled = await this.getOrCreatePooled(key, async () => {
      const mysql = await import('mysql2/promise');
      const pool = mysql.createPool({
        host: resolved.resolvedHost,
        port: resolved.resolvedPort,
        database: db,
        user: resolved.config.username,
        password: resolved.password ?? '',
        ssl: resolveSslOptions(resolved.config),
        connectTimeout: resolved.timeoutMs ?? 30_000,
        connectionLimit: 4,
        enableKeepAlive: true,
        idleTimeout: 60_000
      });
      // The promise wrapper does not forward 'error'; listen on the core pool.
      pool.pool.on('error', (error: unknown) => {
        this.logger.warn(`MySQL pool error for ${key}`, error);
        this.evictPooled(key, (entry) => entry.mysql === pool);
      });
      await pool.query('SELECT 1');
      return {
        mysql: pool,
        dispose: async () => {
          await pool.end();
        }
      };
    });
    if (!pooled.mysql) {
      throw new Error(`Pooled entry for ${key} is not a MySQL pool`);
    }
    return pooled.mysql;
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
    const pooled = await this.getOrCreatePooled(key, async () => {
      const configWithDb = { ...resolved.config, database: dbIndex };
      const client = createRedis({ ...resolved, config: configWithDb });
      await client.connect();
      return {
        redis: client,
        dispose: async () => {
          client.disconnect();
        }
      };
    });
    if (!pooled.redis) {
      throw new Error(`Pooled entry for ${key} is not a Redis client`);
    }
    return pooled.redis;
  }

  /**
   * Returns the cached entry for `key`, or joins an in-flight creation, or runs
   * `create` once. Prevents concurrent first connections from leaking clients.
   */
  private getOrCreatePooled(
    key: string,
    create: () => Promise<PooledSql>
  ): Promise<PooledSql> {
    const existing = this.pool.get(key);
    if (existing) {
      return Promise.resolve(existing);
    }
    const inFlight = this.pendingPool.get(key);
    if (inFlight) {
      return inFlight;
    }

    const creation = (async () => {
      const created = await create();
      this.pool.set(key, created);
      return created;
    })();
    this.pendingPool.set(key, creation);
    const cleanup = () => {
      if (this.pendingPool.get(key) === creation) {
        this.pendingPool.delete(key);
      }
    };
    creation.then(cleanup, cleanup);
    return creation;
  }

  private evictPooled(key: string, matches: (entry: PooledSql) => boolean): void {
    const entry = this.pool.get(key);
    if (!entry || !matches(entry)) {
      return;
    }
    this.pool.delete(key);
    void entry.dispose().catch((error) => {
      this.logger.warn(`Failed to close pooled client ${key} after error`, error);
    });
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
