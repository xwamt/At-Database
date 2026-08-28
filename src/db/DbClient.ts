import type Redis from 'ioredis';
import type { Connection, Pool as MysqlPool } from 'mysql2/promise';
import type { Client, Pool as PgPool } from 'pg';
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
  /** Shared client or pool; `Pool.query` is call-compatible with `Client.query`. */
  pgClient?: Client | PgPool;
  mysqlConnection?: Connection | MysqlPool;
  redis?: Redis;
  /** Database the pooled client is connected to; must match `config.database` to reuse. */
  pooledDatabase?: string;
}

/** One relation returned by `listTables`: base tables and views. */
export interface TableRelation {
  name: string;
  type: 'table' | 'view';
}

export interface DbClient {
  testConnection(options: DbConnectOptions): Promise<void>;
  executeQuery(options: DbConnectOptions, sql: string, params?: unknown[]): Promise<QueryResult>;
  executeUpdate(options: DbConnectOptions, sql: string, params: unknown[]): Promise<number>;
  executeTransaction(options: DbConnectOptions, statements: SqlStatement[]): Promise<void>;
  listDatabases(options: DbConnectOptions): Promise<string[]>;
  /**
   * Lists schemas of one database. PostgreSQL: real namespaces with `public`
   * first; MySQL: the database itself (schema === database).
   */
  listSchemas(options: DbConnectOptions, database: string): Promise<string[]>;
  listTables(
    options: DbConnectOptions,
    database: string,
    schema?: string
  ): Promise<TableRelation[]>;
  listColumns(
    options: DbConnectOptions,
    database: string,
    table: string,
    schema?: string
  ): Promise<Array<{ name: string; dataType: string }>>;
  isView(
    options: DbConnectOptions,
    database: string,
    table: string,
    schema?: string
  ): Promise<boolean>;
  getTableStructure(
    options: DbConnectOptions,
    database: string,
    table: string,
    schema?: string
  ): Promise<TableStructure>;
  /**
   * Fetches the structures of every base table in one schema (PostgreSQL) /
   * database (MySQL) with a fixed number of bulk queries. Structures exclude
   * `ddl` and `tableDetails`. Must run through the driver session directly
   * (never `executeQuery`, whose guard caps result sets at 1000 rows).
   */
  listTableStructures(
    options: DbConnectOptions,
    database: string,
    schema?: string
  ): Promise<Map<string, TableStructure>>;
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
