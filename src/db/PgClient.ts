import { Client } from 'pg';
import type { DbClient, DbConnectOptions } from './DbClient';
import { ensureSelectLimit } from './queryGuard';
import type { QueryResult, TableStructure } from './types';

export type PgConnectOptions = DbConnectOptions;

export class PgClient implements DbClient {
  async testConnection(options: PgConnectOptions): Promise<void> {
    const client = await this.connect(options);
    try {
      await client.query('SELECT 1');
    } finally {
      await client.end();
    }
  }

  async executeQuery(options: PgConnectOptions, sql: string): Promise<QueryResult> {
    const normalizedSql = stripTrailingSemicolon(sql);
    const safeSql = ensureSelectLimit(sql);
    const client = await this.connect(options);
    try {
      const totalCount = await this.tryGetTotalCount(client, normalizedSql);
      const result = await client.query(safeSql);
      const columns = (result.fields ?? []).map((f) => ({
        name: f.name,
        dataType: String(f.dataTypeID)
      }));
      const rows = (result.rows ?? []) as Record<string, unknown>[];
      return {
        columns,
        rows,
        rowCount: rows.length,
        truncated: rows.length >= 1000,
        totalCount
      };
    } finally {
      await client.end();
    }
  }

  async listDatabases(options: PgConnectOptions): Promise<string[]> {
    const client = await this.connect(options);
    try {
      const result = await client.query(
        "SELECT datname FROM pg_database WHERE datistemplate = false ORDER BY datname"
      );
      return result.rows.map((r) => String(r.datname));
    } finally {
      await client.end();
    }
  }

  async listTables(options: PgConnectOptions, database: string): Promise<string[]> {
    const client = await this.connect({ ...options, config: { ...options.config, database } });
    try {
      const result = await client.query(
        `SELECT table_name FROM information_schema.tables
         WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
         ORDER BY table_name`
      );
      return result.rows.map((r) => String(r.table_name));
    } finally {
      await client.end();
    }
  }

  async executeUpdate(options: PgConnectOptions, sql: string, params: unknown[]): Promise<number> {
    const client = await this.connect(options);
    try {
      const result = await client.query(sql, params);
      return result.rowCount ?? 0;
    } finally {
      await client.end();
    }
  }

  async listColumns(
    options: PgConnectOptions,
    database: string,
    table: string
  ): Promise<Array<{ name: string; dataType: string }>> {
    const client = await this.connect({ ...options, config: { ...options.config, database } });
    try {
      const result = await client.query(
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
      await client.end();
    }
  }

  async getTableStructure(
    options: PgConnectOptions,
    database: string,
    table: string
  ): Promise<TableStructure> {
    const client = await this.connect({ ...options, config: { ...options.config, database } });
    try {
      const [columnsResult, indexesResult, foreignKeysResult] = await Promise.all([
        client.query(
          `SELECT column_name, data_type, is_nullable, column_default
           FROM information_schema.columns
           WHERE table_schema = 'public' AND table_name = $1
           ORDER BY ordinal_position`,
          [table]
        ),
        client.query(
          `SELECT i.relname AS index_name,
                  ix.indisunique AS is_unique,
                  array_agg(a.attname ORDER BY ord.n) AS column_names
           FROM pg_class t
           JOIN pg_namespace ns ON ns.oid = t.relnamespace
           JOIN pg_index ix ON t.oid = ix.indrelid
           JOIN pg_class i ON i.oid = ix.indexrelid
           JOIN LATERAL unnest(ix.indkey) WITH ORDINALITY AS ord(attnum, n) ON true
           JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = ord.attnum
           WHERE ns.nspname = 'public' AND t.relname = $1
           GROUP BY i.relname, ix.indisunique
           ORDER BY i.relname`,
          [table]
        ),
        client.query(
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
        )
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
          unique: Boolean(row.is_unique)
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
        }))
      };
    } finally {
      await client.end();
    }
  }

  private async connect(options: PgConnectOptions): Promise<Client> {
    const { config, password, timeoutMs = 30_000 } = options;
    const client = new Client({
      host: config.host,
      port: config.port,
      database: config.database,
      user: config.username,
      password: password ?? '',
      ssl: config.ssl ? { rejectUnauthorized: false } : undefined,
      connectionTimeoutMillis: timeoutMs
    });
    await client.connect();
    return client;
  }

  private async tryGetTotalCount(client: Client, sql: string): Promise<number | undefined> {
    if (!sql) {
      return undefined;
    }

    try {
      const countResult = await client.query(
        `SELECT COUNT(*)::bigint AS total_count FROM (${sql}) AS atdb_count`
      );
      return parseTotalCount(countResult.rows?.[0]?.total_count);
    } catch {
      return undefined;
    }
  }
}

function stripTrailingSemicolon(sql: string): string {
  return sql.trim().replace(/;+\s*$/g, '');
}

function parseTotalCount(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.trunc(value);
  }
  if (typeof value === 'bigint') {
    return Number(value);
  }
  if (typeof value === 'string' && /^\d+$/.test(value)) {
    return Number(value);
  }
  return undefined;
}
