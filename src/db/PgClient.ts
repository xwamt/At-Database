import type { Client, Pool, QueryResult as PgQueryResult } from 'pg';
import type { DbClient, DbConnectOptions, SqlStatement } from './DbClient';
import {
  extractPgPrimaryKeyFromIndexRows,
  mapPrimaryKeyColumnRows,
  PG_PRIMARY_KEY_COLUMNS_SQL
} from './primaryKeyColumns';
import { runSqlTransaction } from './sqlTransaction';
import { ensureSelectLimit } from './queryGuard';
import type { QueryResult, TableStructure } from './types';
import { resolveSslOptions } from './sslOptions';

export type PgConnectOptions = DbConnectOptions;

/** Hard cap on rows returned to the webview even when the SQL carries a larger LIMIT. */
const MAX_RESULT_ROWS = 5000;

/** Minimal query surface shared by `pg.Client`, `pg.Pool`, and `pg.PoolClient`. */
interface PgQueryable {
  query(sql: string, values?: unknown[]): Promise<PgQueryResult>;
}

interface PgSession {
  client: PgQueryable;
  /** Set when the shared handle is a pool; transactions must pin one connection. */
  pool?: Pool;
  /** Set when this session created a dedicated client that must be closed on release. */
  ownedClient?: Client;
}

function isPgPool(candidate: Client | Pool): candidate is Pool {
  return typeof (candidate as Pool).totalCount === 'number';
}

export class PgClient implements DbClient {
  async testConnection(options: PgConnectOptions): Promise<void> {
    const session = await this.connect(options);
    try {
      await session.client.query('SELECT 1');
    } finally {
      await this.release(session);
    }
  }

  async executeQuery(
    options: PgConnectOptions,
    sql: string,
    params: unknown[] = []
  ): Promise<QueryResult> {
    const safeSql = ensureSelectLimit(sql);
    const session = await this.connect(options);
    try {
      const result = await session.client.query(safeSql, params);
      const columns = (result.fields ?? []).map((f) => ({
        name: f.name,
        dataType: String(f.dataTypeID)
      }));
      const allRows = (result.rows ?? []) as Record<string, unknown>[];
      const rows = allRows.length > MAX_RESULT_ROWS ? allRows.slice(0, MAX_RESULT_ROWS) : allRows;
      return {
        columns,
        rows,
        rowCount: rows.length,
        truncated: allRows.length > MAX_RESULT_ROWS || rows.length >= 1000
      };
    } finally {
      await this.release(session);
    }
  }

  async listDatabases(options: PgConnectOptions): Promise<string[]> {
    const session = await this.connect(options);
    try {
      const result = await session.client.query(
        "SELECT datname FROM pg_database WHERE datistemplate = false ORDER BY datname"
      );
      return result.rows.map((r) => String(r.datname));
    } finally {
      await this.release(session);
    }
  }

  async listTables(options: PgConnectOptions, database: string): Promise<string[]> {
    const session = await this.connect({ ...options, config: { ...options.config, database } });
    try {
      const result = await session.client.query(
        `SELECT table_name FROM information_schema.tables
         WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
         ORDER BY table_name`
      );
      return result.rows.map((r) => String(r.table_name));
    } finally {
      await this.release(session);
    }
  }

  async executeUpdate(options: PgConnectOptions, sql: string, params: unknown[]): Promise<number> {
    const session = await this.connect(options);
    try {
      const result = await session.client.query(sql, params);
      return result.rowCount ?? 0;
    } finally {
      await this.release(session);
    }
  }

  async executeTransaction(
    options: PgConnectOptions,
    statements: SqlStatement[]
  ): Promise<void> {
    const session = await this.connect(options);
    try {
      if (session.pool) {
        // Pin one connection so BEGIN/COMMIT run on the same session.
        const pinned = await session.pool.connect();
        try {
          await runSqlTransaction((sql, params) => pinned.query(sql, params ?? []), statements);
        } finally {
          pinned.release();
        }
        return;
      }
      await runSqlTransaction(
        (sql, params) => session.client.query(sql, params ?? []),
        statements
      );
    } finally {
      await this.release(session);
    }
  }

  async listColumns(
    options: PgConnectOptions,
    database: string,
    table: string
  ): Promise<Array<{ name: string; dataType: string }>> {
    const session = await this.connect({ ...options, config: { ...options.config, database } });
    try {
      const result = await session.client.query(
        `SELECT column_name, data_type
         FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = $1
         ORDER BY ordinal_position`,
        [table]
      );
      return result.rows.map((row) => ({
        name: String(row.column_name),
        dataType: String(row.data_type)
      }));
    } finally {
      await this.release(session);
    }
  }

  async isView(
    options: PgConnectOptions,
    database: string,
    table: string
  ): Promise<boolean> {
    const session = await this.connect({ ...options, config: { ...options.config, database } });
    try {
      const result = await session.client.query(
        `SELECT table_type
         FROM information_schema.tables
         WHERE table_schema = 'public'
           AND table_name = $1
         LIMIT 1`,
        [table]
      );
      const tableType = String(result.rows[0]?.table_type ?? '');
      return tableType.toUpperCase() === 'VIEW';
    } finally {
      await this.release(session);
    }
  }

  async getTableStructure(
    options: PgConnectOptions,
    database: string,
    table: string
  ): Promise<TableStructure> {
    const session = await this.connect({ ...options, config: { ...options.config, database } });
    try {
      const [columnsResult, indexesResult, foreignKeysResult, primaryKeyResult] = await Promise.all([
        session.client.query(
          `SELECT column_name, data_type, is_nullable, column_default
           FROM information_schema.columns
           WHERE table_schema = 'public' AND table_name = $1
           ORDER BY ordinal_position`,
          [table]
        ),
        session.client.query(
          `SELECT i.relname AS index_name,
                  ix.indisunique AS is_unique,
                  ix.indisprimary AS is_primary,
                  array_agg(a.attname ORDER BY ord.n) AS column_names
           FROM pg_class t
           JOIN pg_namespace ns ON ns.oid = t.relnamespace
           JOIN pg_index ix ON t.oid = ix.indrelid
           JOIN pg_class i ON i.oid = ix.indexrelid
           JOIN LATERAL unnest(ix.indkey) WITH ORDINALITY AS ord(attnum, n) ON true
           JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = ord.attnum
           WHERE ns.nspname = 'public' AND t.relname = $1
           GROUP BY i.relname, ix.indisunique, ix.indisprimary
           ORDER BY i.relname`,
          [table]
        ),
        session.client.query(
          `SELECT tc.constraint_name AS name,
                  array_agg(kcu.column_name ORDER BY kcu.ordinal_position) AS columns,
                  ccu.table_name AS referenced_table,
                  array_agg(ccu.column_name ORDER BY kcu.ordinal_position) AS referenced_columns
           FROM information_schema.table_constraints tc
           JOIN information_schema.key_column_usage kcu
             ON tc.constraint_name = kcu.constraint_name
            AND tc.table_schema = kcu.table_schema
           JOIN information_schema.constraint_column_usage ccu
             ON ccu.constraint_name = tc.constraint_name
            AND ccu.table_schema = tc.table_schema
           WHERE tc.constraint_type = 'FOREIGN KEY'
             AND tc.table_schema = 'public'
             AND tc.table_name = $1
           GROUP BY tc.constraint_name, ccu.table_name
           ORDER BY tc.constraint_name`,
          [table]
        ),
        session.client.query(PG_PRIMARY_KEY_COLUMNS_SQL, [table, 'public'])
      ]);

      return {
        columns: columnsResult.rows.map((row) => ({
          name: String(row.column_name),
          dataType: String(row.data_type),
          nullable: String(row.is_nullable).toUpperCase() === 'YES',
          defaultValue:
            row.column_default === null || row.column_default === undefined
              ? undefined
              : String(row.column_default)
        })),
        indexes: indexesResult.rows.map((row) => ({
          name: String(row.index_name),
          columns: Array.isArray(row.column_names)
            ? row.column_names.map((value: unknown) => String(value))
            : [],
          unique: Boolean(row.is_unique),
          primary: Boolean(row.is_primary)
        })),
        foreignKeys: foreignKeysResult.rows.map((row) => ({
          name: String(row.name),
          columns: Array.isArray(row.columns)
            ? row.columns.map((value: unknown) => String(value))
            : [],
          referencedTable: String(row.referenced_table),
          referencedColumns: Array.isArray(row.referenced_columns)
            ? row.referenced_columns.map((value: unknown) => String(value))
            : []
        })),
        primaryKeyColumns: (() => {
          const fromConstraints = mapPrimaryKeyColumnRows(
            primaryKeyResult.rows as Array<Record<string, unknown>>
          );
          if (fromConstraints.length > 0) {
            return fromConstraints;
          }
          return extractPgPrimaryKeyFromIndexRows(
            indexesResult.rows as unknown as Array<Record<string, unknown>>
          );
        })()
      };
    } finally {
      await this.release(session);
    }
  }

  private async connect(options: PgConnectOptions): Promise<PgSession> {
    if (options.pgClient && options.pooledDatabase === options.config.database) {
      return isPgPool(options.pgClient)
        ? { client: options.pgClient, pool: options.pgClient }
        : { client: options.pgClient };
    }

    const { config, password, timeoutMs = 30_000 } = options;
    const { Client } = await import('pg');
    const client = new Client({
      host: config.host,
      port: config.port,
      database: config.database,
      user: config.username,
      password: password ?? '',
      ssl: resolveSslOptions(config),
      connectionTimeoutMillis: timeoutMs
    });
    await client.connect();
    return { client, ownedClient: client };
  }

  private async release(session: PgSession): Promise<void> {
    if (session.ownedClient) {
      await session.ownedClient.end();
    }
  }
}
