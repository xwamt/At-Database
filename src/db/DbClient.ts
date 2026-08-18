import type Redis from 'ioredis';
import type { Connection } from 'mysql2/promise';
import type { Client } from 'pg';
import type { ConnectionConfig } from '../config/schema';
import { MysqlClient } from './MysqlClient';
import { PgClient } from './PgClient';
import type { QueryResult, TableStructure } from './types';

export type SupportedDriver = ConnectionConfig['driver'] | 'mysql';

export interface SqlStatement {
  sql: string;
  params: unknown[];
}

export interface DbConnectOptions {
  config: ConnectionConfig;
  password?: string;
  timeoutMs?: number;
  pgClient?: Client;
  mysqlConnection?: Connection;
  redis?: Redis;
  /** Database the pooled client is connected to; must match `config.database` to reuse. */
  pooledDatabase?: string;
}

export interface DbClient {
  testConnection(options: DbConnectOptions): Promise<void>;
  executeQuery(options: DbConnectOptions, sql: string, params?: unknown[]): Promise<QueryResult>;
  executeUpdate(options: DbConnectOptions, sql: string, params: unknown[]): Promise<number>;
  executeTransaction(options: DbConnectOptions, statements: SqlStatement[]): Promise<void>;
  listDatabases(options: DbConnectOptions): Promise<string[]>;
  listTables(options: DbConnectOptions, database: string): Promise<string[]>;
  listColumns(
    options: DbConnectOptions,
    database: string,
    table: string
  ): Promise<Array<{ name: string; dataType: string }>>;
  isView(options: DbConnectOptions, database: string, table: string): Promise<boolean>;
  getTableStructure(
    options: DbConnectOptions,
    database: string,
    table: string
  ): Promise<TableStructure>;
}

export function createDbClient(driver: SupportedDriver): DbClient {
  if (driver === 'postgresql') {
    return new PgClient();
  }
  if (driver === 'mysql') {
    return new MysqlClient();
  }
  throw new Error(`Unsupported driver: ${driver}`);
}
