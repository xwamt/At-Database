import type { Client, Pool, QueryResult as PgQueryResult } from 'pg';
import type { DbClient, DbConnectOptions, SqlStatement, TableRelation } from './DbClient';
import { buildPgCreateTableDdl } from './pgDdl';
import {
  extractPgPrimaryKeyFromIndexRows,
  mapPrimaryKeyColumnRows,
  PG_PRIMARY_KEY_COLUMNS_BULK_SQL,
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

/**
 * The pg driver returns bigints as strings; `reltuples` is -1 on never-yet
 * ANALYZEd tables (PG14+), which must read as "unknown", not a size.
 */
function toNonNegativeNumber(value: unknown): number | undefined {
  if (value === null || value === undefined) {
    return undefined;
  }
  const num = Number(value);
  return Number.isFinite(num) && num >= 0 ? num : undefined;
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

  async listSchemas(options: PgConnectOptions, database: string): Promise<string[]> {
    const session = await this.connect({ ...options, config: { ...options.config, database } });
    try {
      // pg_namespace instead of information_schema.schemata: the latter's
      // permission filtering is inconsistent across server versions.
      // `ORDER BY (nspname <> 'public')` pins public first (false < true).
      const result = await session.client.query(
        `SELECT n.nspname AS schema_name
         FROM pg_catalog.pg_namespace n
         WHERE n.nspname NOT IN ('pg_catalog', 'information_schema', 'pg_toast')
           AND n.nspname NOT LIKE 'pg_temp_%'
           AND n.nspname NOT LIKE 'pg_toast_temp_%'
         ORDER BY (n.nspname <> 'public'), n.nspname`
      );
      return result.rows.map((r) => String(r.schema_name));
    } finally {
      await this.release(session);
    }
  }

  async listTables(
    options: PgConnectOptions,
    database: string,
    schema?: string
  ): Promise<TableRelation[]> {
    const targetSchema = schema ?? 'public';
    const session = await this.connect({ ...options, config: { ...options.config, database } });
    try {
      const result = await session.client.query(
        `SELECT table_name, table_type FROM information_schema.tables
         WHERE table_schema = $1 AND table_type IN ('BASE TABLE', 'VIEW')
         ORDER BY table_name`,
        [targetSchema]
      );
      return result.rows.map((r) => ({
        name: String(r.table_name),
        type: String(r.table_type).toUpperCase() === 'VIEW' ? ('view' as const) : ('table' as const)
      }));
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
    table: string,
    schema?: string
  ): Promise<Array<{ name: string; dataType: string }>> {
    const targetSchema = schema ?? 'public';
    const session = await this.connect({ ...options, config: { ...options.config, database } });
    try {
      const result = await session.client.query(
        `SELECT column_name, data_type
         FROM information_schema.columns
         WHERE table_schema = $2 AND table_name = $1
         ORDER BY ordinal_position`,
        [table, targetSchema]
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
    table: string,
    schema?: string
  ): Promise<boolean> {
    const targetSchema = schema ?? 'public';
    const session = await this.connect({ ...options, config: { ...options.config, database } });
    try {
      const result = await session.client.query(
        `SELECT table_type
         FROM information_schema.tables
         WHERE table_schema = $2
           AND table_name = $1
         LIMIT 1`,
        [table, targetSchema]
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
    table: string,
    schema?: string
  ): Promise<TableStructure> {
    const targetSchema = schema ?? 'public';
    const session = await this.connect({ ...options, config: { ...options.config, database } });
    try {
      const [columnsResult, indexesResult, foreignKeysResult, primaryKeyResult, detailsResult] =
        await Promise.all([
          session.client.query(
            `SELECT c.column_name,
                    c.data_type,
                    c.is_nullable,
                    c.column_default,
                    format_type(a.atttypid, a.atttypmod) AS formatted_type,
                    col_description(pgc.oid, c.ordinal_position) AS column_comment
             FROM information_schema.columns c
             JOIN pg_catalog.pg_namespace n ON n.nspname = c.table_schema
             JOIN pg_catalog.pg_class pgc ON pgc.relname = c.table_name AND pgc.relnamespace = n.oid
             JOIN pg_catalog.pg_attribute a ON a.attrelid = pgc.oid AND a.attname = c.column_name
             WHERE c.table_schema = $2 AND c.table_name = $1
             ORDER BY c.ordinal_position`,
            [table, targetSchema]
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
             WHERE ns.nspname = $2 AND t.relname = $1
             GROUP BY i.relname, ix.indisunique, ix.indisprimary
             ORDER BY i.relname`,
            [table, targetSchema]
          ),
          session.client.query(
            `SELECT tc.constraint_name AS name,
                    array_agg(kcu.column_name ORDER BY kcu.ordinal_position) AS columns,
                    ccu.table_name AS referenced_table,
                    ccu.table_schema AS referenced_schema,
                    array_agg(ccu.column_name ORDER BY kcu.ordinal_position) AS referenced_columns
             FROM information_schema.table_constraints tc
             JOIN information_schema.key_column_usage kcu
               ON tc.constraint_name = kcu.constraint_name
              AND tc.table_schema = kcu.table_schema
             JOIN information_schema.constraint_column_usage ccu
               ON ccu.constraint_name = tc.constraint_name
              AND ccu.table_schema = tc.table_schema
             WHERE tc.constraint_type = 'FOREIGN KEY'
               AND tc.table_schema = $2
               AND tc.table_name = $1
             GROUP BY tc.constraint_name, ccu.table_name, ccu.table_schema
             ORDER BY tc.constraint_name`,
            [table, targetSchema]
          ),
          session.client.query(PG_PRIMARY_KEY_COLUMNS_SQL, [table, targetSchema]),
          // Size/estimate metadata is best-effort: a permission failure must
          // not take down the whole structure fetch.
          session.client
            .query(
              `SELECT c.reltuples::bigint AS table_rows,
                      pg_table_size(c.oid)::bigint AS data_length,
                      pg_indexes_size(c.oid)::bigint AS index_length,
                      obj_description(c.oid, 'pg_class') AS table_comment
               FROM pg_catalog.pg_class c
               JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
               WHERE n.nspname = $2 AND c.relname = $1`,
              [table, targetSchema]
            )
            .catch(() => ({ rows: [] }) as unknown as PgQueryResult)
        ]);

      const detailRow = detailsResult.rows[0] as Record<string, unknown> | undefined;
      const structure: TableStructure = {
        columns: columnsResult.rows.map((row) => ({
          name: String(row.column_name),
          dataType: String(row.data_type),
          nullable: String(row.is_nullable).toUpperCase() === 'YES',
          defaultValue:
            row.column_default === null || row.column_default === undefined
              ? undefined
              : String(row.column_default),
          formattedType: row.formatted_type ? String(row.formatted_type) : undefined,
          comment: row.column_comment ? String(row.column_comment) : undefined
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
          referencedSchema: row.referenced_schema ? String(row.referenced_schema) : undefined,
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
        })(),
        tableDetails: detailRow
          ? {
              tableRows: toNonNegativeNumber(detailRow.table_rows),
              dataLength: toNonNegativeNumber(detailRow.data_length),
              indexLength: toNonNegativeNumber(detailRow.index_length),
              comment: detailRow.table_comment ? String(detailRow.table_comment) : undefined
            }
          : undefined
      };

      try {
        structure.ddl = buildPgCreateTableDdl({ schema: targetSchema, table, structure });
      } catch {
        // Synthesis failure leaves ddl empty; the structure itself is intact.
      }
      return structure;
    } finally {
      await this.release(session);
    }
  }

  /**
   * Bulk variant used by Schema Diff: four queries per schema, all issued on
   * the session directly so the executeQuery guard's 1000-row cap never
   * applies. Structures exclude `ddl` and `tableDetails`.
   */
  async listTableStructures(
    options: PgConnectOptions,
    database: string,
    schema?: string
  ): Promise<Map<string, TableStructure>> {
    const targetSchema = schema ?? 'public';
    const session = await this.connect({ ...options, config: { ...options.config, database } });
    try {
      // Sequential on purpose: a single pg client serializes queries anyway.
      const columnsResult = await session.client.query(
        `SELECT c.table_name, c.column_name, c.data_type, c.is_nullable, c.column_default,
                format_type(a.atttypid, a.atttypmod) AS formatted_type
         FROM information_schema.columns c
         JOIN pg_catalog.pg_namespace n ON n.nspname = c.table_schema
         JOIN pg_catalog.pg_class pgc ON pgc.relname = c.table_name AND pgc.relnamespace = n.oid
         JOIN pg_catalog.pg_attribute a ON a.attrelid = pgc.oid AND a.attname = c.column_name
         WHERE c.table_schema = $1
         ORDER BY c.table_name, c.ordinal_position`,
        [targetSchema]
      );
      const indexesResult = await session.client.query(
        `SELECT t.relname AS table_name,
                i.relname AS index_name,
                ix.indisunique AS is_unique,
                ix.indisprimary AS is_primary,
                array_agg(a.attname ORDER BY ord.n) AS column_names
         FROM pg_class t
         JOIN pg_namespace ns ON ns.oid = t.relnamespace
         JOIN pg_index ix ON t.oid = ix.indrelid
         JOIN pg_class i ON i.oid = ix.indexrelid
         JOIN LATERAL unnest(ix.indkey) WITH ORDINALITY AS ord(attnum, n) ON true
         JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = ord.attnum
         WHERE ns.nspname = $1 AND t.relkind = 'r'
         GROUP BY t.relname, i.relname, ix.indisunique, ix.indisprimary
         ORDER BY t.relname, i.relname`,
        [targetSchema]
      );
      const foreignKeysResult = await session.client.query(
        `SELECT tc.table_name,
                tc.constraint_name AS name,
                array_agg(kcu.column_name ORDER BY kcu.ordinal_position) AS columns,
                ccu.table_name AS referenced_table,
                ccu.table_schema AS referenced_schema,
                array_agg(ccu.column_name ORDER BY kcu.ordinal_position) AS referenced_columns
         FROM information_schema.table_constraints tc
         JOIN information_schema.key_column_usage kcu
           ON tc.constraint_name = kcu.constraint_name AND tc.table_schema = kcu.table_schema
         JOIN information_schema.constraint_column_usage ccu
           ON ccu.constraint_name = tc.constraint_name AND ccu.table_schema = tc.table_schema
         WHERE tc.constraint_type = 'FOREIGN KEY' AND tc.table_schema = $1
         GROUP BY tc.table_name, tc.constraint_name, ccu.table_name, ccu.table_schema
         ORDER BY tc.table_name, tc.constraint_name`,
        [targetSchema]
      );
      const primaryKeysResult = await session.client.query(PG_PRIMARY_KEY_COLUMNS_BULK_SQL, [
        targetSchema
      ]);

      const structures = new Map<string, TableStructure>();
      const ensure = (tableName: string): TableStructure => {
        let structure = structures.get(tableName);
        if (!structure) {
          structure = { columns: [], indexes: [], foreignKeys: [], primaryKeyColumns: [] };
          structures.set(tableName, structure);
        }
        return structure;
      };

      for (const row of columnsResult.rows) {
        const tableName = String(row.table_name ?? '');
        if (!tableName) {
          continue;
        }
        ensure(tableName).columns.push({
          name: String(row.column_name),
          dataType: String(row.data_type),
          nullable: String(row.is_nullable).toUpperCase() === 'YES',
          defaultValue:
            row.column_default === null || row.column_default === undefined
              ? undefined
              : String(row.column_default),
          formattedType: row.formatted_type ? String(row.formatted_type) : undefined
        });
      }

      for (const row of indexesResult.rows) {
        const tableName = String(row.table_name ?? '');
        if (!tableName) {
          continue;
        }
        ensure(tableName).indexes.push({
          name: String(row.index_name),
          columns: Array.isArray(row.column_names)
            ? row.column_names.map((value: unknown) => String(value))
            : [],
          unique: Boolean(row.is_unique),
          primary: Boolean(row.is_primary)
        });
      }

      for (const row of foreignKeysResult.rows) {
        const tableName = String(row.table_name ?? '');
        if (!tableName) {
          continue;
        }
        ensure(tableName).foreignKeys.push({
          name: String(row.name),
          columns: Array.isArray(row.columns)
            ? row.columns.map((value: unknown) => String(value))
            : [],
          referencedTable: String(row.referenced_table),
          referencedSchema: row.referenced_schema ? String(row.referenced_schema) : undefined,
          referencedColumns: Array.isArray(row.referenced_columns)
            ? row.referenced_columns.map((value: unknown) => String(value))
            : []
        });
      }

      for (const row of primaryKeysResult.rows) {
        const tableName = String(row.table_name ?? '');
        const columnName = String(row.column_name ?? '').trim();
        if (!tableName || !columnName) {
          continue;
        }
        ensure(tableName).primaryKeyColumns.push(columnName);
      }

      // Same fallback as the single-table path: derive missing PKs from the
      // primary-flagged index rows.
      for (const structure of structures.values()) {
        if (structure.primaryKeyColumns.length === 0) {
          const primaryIndex = structure.indexes.find((idx) => idx.primary);
          if (primaryIndex) {
            structure.primaryKeyColumns = [...primaryIndex.columns];
          }
        }
      }

      return structures;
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
