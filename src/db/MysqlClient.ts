import type { DbClient, DbConnectOptions, SqlStatement, TableRelation } from './DbClient';
import { runSqlTransaction } from './sqlTransaction';
import type { Connection, Pool, ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import { ensureSelectLimit } from './queryGuard';
import { extractMysqlPrimaryKeyColumns } from './primaryKeyColumns';
import type { QueryResult, TableStructure } from './types';
import { resolveSslOptions } from './sslOptions';

/** Hard cap on rows returned to the webview even when the SQL carries a larger LIMIT. */
const MAX_RESULT_ROWS = 5000;

interface MysqlSession {
  connection: Connection;
  /** Set when the shared handle is a pool; transactions must pin one connection. */
  pool?: Pool;
  /** Set when this session created a dedicated connection that must be closed on release. */
  ownedConnection?: Connection;
}

function isMysqlPool(candidate: Connection | Pool): candidate is Pool {
  return typeof (candidate as Pool).getConnection === 'function';
}

export class MysqlClient implements DbClient {
  async testConnection(options: DbConnectOptions): Promise<void> {
    const session = await this.connect(options);
    try {
      await session.connection.query('SELECT 1');
    } finally {
      await this.release(session);
    }
  }

  async executeQuery(
    options: DbConnectOptions,
    sql: string,
    params: unknown[] = []
  ): Promise<QueryResult> {
    const safeSql = ensureSelectLimit(sql);
    const session = await this.connect(options);
    try {
      // Client-side timeout so a runaway server-side query cannot pin the
      // connection after the caller's withTimeout has already given up.
      const [rows, fields] = await session.connection.query(
        { sql: safeSql, timeout: options.timeoutMs ?? 30_000 },
        params as any[]
      );
      const allRows = Array.isArray(rows) ? (rows as Record<string, unknown>[]) : [];
      const normalizedRows =
        allRows.length > MAX_RESULT_ROWS ? allRows.slice(0, MAX_RESULT_ROWS) : allRows;
      const normalizedFields = Array.isArray(fields)
        ? fields.map((field) => ({
            name: String(field.name),
            dataType: String((field as { columnType?: unknown; type?: unknown }).columnType ?? field.type)
          }))
        : [];
      return {
        columns: normalizedFields,
        rows: normalizedRows,
        rowCount: normalizedRows.length,
        truncated: allRows.length > MAX_RESULT_ROWS || normalizedRows.length >= 1000
      };
    } finally {
      await this.release(session);
    }
  }

  async executeUpdate(
    options: DbConnectOptions,
    sql: string,
    params: unknown[]
  ): Promise<number> {
    const session = await this.connect(options);
    try {
      const [result] = await session.connection.execute<ResultSetHeader>(sql, params as any[]);
      return result.affectedRows ?? 0;
    } finally {
      await this.release(session);
    }
  }

  async executeTransaction(
    options: DbConnectOptions,
    statements: SqlStatement[]
  ): Promise<void> {
    const session = await this.connect(options);
    try {
      if (session.pool) {
        // Pin one connection so BEGIN/COMMIT run on the same session.
        const pinned = await session.pool.getConnection();
        try {
          await this.runStatements(pinned, statements);
        } finally {
          pinned.release();
        }
        return;
      }
      await this.runStatements(session.connection, statements);
    } finally {
      await this.release(session);
    }
  }

  private async runStatements(connection: Connection, statements: SqlStatement[]): Promise<void> {
    await runSqlTransaction(async (sql, params) => {
      if (params && params.length > 0) {
        await connection.execute(sql, params as any[]);
      } else {
        await connection.query(sql);
      }
    }, statements);
  }

  async listDatabases(options: DbConnectOptions): Promise<string[]> {
    const session = await this.connect(options);
    try {
      const [rows] = await session.connection.query<RowDataPacket[]>('SHOW DATABASES');
      return rows.map((row) => String(row.Database));
    } finally {
      await this.release(session);
    }
  }

  /**
   * MySQL has no schema layer distinct from the database; the stub keeps the
   * DbClient interface total without issuing SQL.
   */
  async listSchemas(_options: DbConnectOptions, database: string): Promise<string[]> {
    return [database];
  }

  async listTables(
    options: DbConnectOptions,
    database: string,
    _schema?: string
  ): Promise<TableRelation[]> {
    const session = await this.connect({
      ...options,
      config: { ...options.config, database }
    });
    try {
      const [rows] = await session.connection.query<RowDataPacket[]>(
        `SELECT table_name, table_type
         FROM information_schema.tables
         WHERE table_schema = ?
           AND table_type IN ('BASE TABLE', 'VIEW')
         ORDER BY table_name`,
        [database]
      );
      return rows.map((row) => ({
        name: String(rowField(row, 'table_name')),
        type:
          String(rowField(row, 'table_type') ?? '').toUpperCase() === 'VIEW'
            ? ('view' as const)
            : ('table' as const)
      }));
    } finally {
      await this.release(session);
    }
  }

  async listColumns(
    options: DbConnectOptions,
    database: string,
    table: string,
    _schema?: string
  ): Promise<Array<{ name: string; dataType: string }>> {
    const session = await this.connect({
      ...options,
      config: { ...options.config, database }
    });
    try {
      const [rows] = await session.connection.query<RowDataPacket[]>(
        `SELECT column_name, data_type
         FROM information_schema.columns
         WHERE table_schema = ?
           AND table_name = ?
         ORDER BY ordinal_position`,
        [database, table]
      );
      return rows.map((row) => ({
        name: String(rowField(row, 'column_name')),
        dataType: String(rowField(row, 'data_type'))
      }));
    } finally {
      await this.release(session);
    }
  }

  async isView(
    options: DbConnectOptions,
    database: string,
    table: string,
    _schema?: string
  ): Promise<boolean> {
    const session = await this.connect({
      ...options,
      config: { ...options.config, database }
    });
    try {
      const [rows] = await session.connection.query<RowDataPacket[]>(
        `SELECT table_type
         FROM information_schema.tables
         WHERE table_schema = ?
           AND table_name = ?
         LIMIT 1`,
        [database, table]
      );
      const tableType = String(rowField(rows[0] ?? ({} as RowDataPacket), 'table_type') ?? '');
      return tableType.toUpperCase() === 'VIEW';
    } finally {
      await this.release(session);
    }
  }

  async getTableStructure(
    options: DbConnectOptions,
    database: string,
    table: string,
    _schema?: string
  ): Promise<TableStructure> {
    const session = await this.connect({
      ...options,
      config: { ...options.config, database }
    });
    const safeQuery = async (sql: string, params?: unknown[]) => {
      try {
        const promise = session.connection.query<RowDataPacket[]>(sql, params);
        if (promise && typeof promise.then === 'function') {
          return await promise;
        }
        return [[], []] as unknown as [RowDataPacket[], unknown];
      } catch {
        return [[], []] as unknown as [RowDataPacket[], unknown];
      }
    };

    try {
      const [[columnRows], [indexRows], [foreignKeyRows], tableRows, ddlRows] = await Promise.all([
        safeQuery(
          `SELECT column_name, data_type, is_nullable, column_default, column_comment
           FROM information_schema.columns
           WHERE table_schema = ?
             AND table_name = ?
           ORDER BY ordinal_position`,
          [database, table]
        ),
        safeQuery(
          `SELECT index_name, non_unique, column_name
           FROM information_schema.statistics
           WHERE table_schema = ?
             AND table_name = ?
           ORDER BY index_name, seq_in_index`,
          [database, table]
        ),
        safeQuery(
          `SELECT constraint_name, column_name, referenced_table_name, referenced_column_name
           FROM information_schema.key_column_usage
           WHERE table_schema = ?
             AND table_name = ?
             AND referenced_table_name IS NOT NULL
           ORDER BY constraint_name, ordinal_position`,
          [database, table]
        ),
        safeQuery(
          `SELECT engine, table_rows, data_length, index_length, table_collation, create_time, table_comment
           FROM information_schema.tables
           WHERE table_schema = ?
             AND table_name = ?
           LIMIT 1`,
          [database, table]
        ),
        safeQuery(
          `SHOW CREATE TABLE \`${database.replace(/`/g, '``')}\`.\`${table.replace(/`/g, '``')}\``
        )
      ]);

      const tableMetaRow = Array.isArray(tableRows[0]) && tableRows[0][0] ? tableRows[0][0] : undefined;
      const ddlRow = Array.isArray(ddlRows[0]) && ddlRows[0][0] ? ddlRows[0][0] : undefined;
      const ddlText = ddlRow ? String(Object.values(ddlRow)[1] ?? '') : undefined;

      return {
        columns: (columnRows ?? []).map((row) => ({
          name: String(rowField(row, 'column_name')),
          dataType: String(rowField(row, 'data_type')),
          nullable: String(rowField(row, 'is_nullable')).toUpperCase() === 'YES',
          defaultValue:
            rowField(row, 'column_default') === null || rowField(row, 'column_default') === undefined
              ? undefined
              : String(rowField(row, 'column_default')),
          comment: String(rowField(row, 'column_comment') ?? '')
        })),
        indexes: this.groupIndexes(indexRows ?? []),
        foreignKeys: this.groupForeignKeys(foreignKeyRows ?? []),
        primaryKeyColumns: extractMysqlPrimaryKeyColumns(indexRows ?? [], (row, field) =>
          rowField(row as RowDataPacket, field)
        ),
        tableDetails: tableMetaRow
          ? {
              engine: rowField(tableMetaRow, 'engine') ? String(rowField(tableMetaRow, 'engine')) : undefined,
              tableRows: rowField(tableMetaRow, 'table_rows') !== null ? Number(rowField(tableMetaRow, 'table_rows')) : undefined,
              dataLength: rowField(tableMetaRow, 'data_length') !== null ? Number(rowField(tableMetaRow, 'data_length')) : undefined,
              indexLength: rowField(tableMetaRow, 'index_length') !== null ? Number(rowField(tableMetaRow, 'index_length')) : undefined,
              collation: rowField(tableMetaRow, 'table_collation') ? String(rowField(tableMetaRow, 'table_collation')) : undefined,
              createTime: rowField(tableMetaRow, 'create_time') ? String(rowField(tableMetaRow, 'create_time')) : undefined,
              comment: rowField(tableMetaRow, 'table_comment') ? String(rowField(tableMetaRow, 'table_comment')) : undefined
            }
          : undefined,
        ddl: ddlText || undefined
      };
    } finally {
      await this.release(session);
    }
  }

  /**
   * Bulk variant used by Schema Diff: three information_schema queries for
   * the whole database, issued on the driver session directly so the
   * executeQuery guard's 1000-row cap never applies. Structures exclude
   * `ddl` (SHOW CREATE TABLE stays per-table) and `tableDetails`.
   */
  async listTableStructures(
    options: DbConnectOptions,
    database: string,
    _schema?: string
  ): Promise<Map<string, TableStructure>> {
    const session = await this.connect({
      ...options,
      config: { ...options.config, database }
    });
    try {
      const [columnRows] = await session.connection.query<RowDataPacket[]>(
        `SELECT table_name, column_name, data_type, is_nullable, column_default
         FROM information_schema.columns
         WHERE table_schema = ?
         ORDER BY table_name, ordinal_position`,
        [database]
      );
      const [indexRows] = await session.connection.query<RowDataPacket[]>(
        `SELECT table_name, index_name, non_unique, column_name
         FROM information_schema.statistics
         WHERE table_schema = ?
         ORDER BY table_name, index_name, seq_in_index`,
        [database]
      );
      const [foreignKeyRows] = await session.connection.query<RowDataPacket[]>(
        `SELECT table_name, constraint_name, column_name, referenced_table_name, referenced_column_name
         FROM information_schema.key_column_usage
         WHERE table_schema = ?
           AND referenced_table_name IS NOT NULL
         ORDER BY table_name, constraint_name, ordinal_position`,
        [database]
      );

      const structures = new Map<string, TableStructure>();
      const ensure = (tableName: string): TableStructure => {
        let structure = structures.get(tableName);
        if (!structure) {
          structure = { columns: [], indexes: [], foreignKeys: [], primaryKeyColumns: [] };
          structures.set(tableName, structure);
        }
        return structure;
      };

      for (const row of columnRows ?? []) {
        const tableName = String(rowField(row, 'table_name') ?? '');
        if (!tableName) {
          continue;
        }
        const defaultValue = rowField(row, 'column_default');
        ensure(tableName).columns.push({
          name: String(rowField(row, 'column_name')),
          dataType: String(rowField(row, 'data_type')),
          nullable: String(rowField(row, 'is_nullable')).toUpperCase() === 'YES',
          defaultValue:
            defaultValue === null || defaultValue === undefined ? undefined : String(defaultValue)
        });
      }

      const indexRowsByTable = new Map<string, RowDataPacket[]>();
      for (const row of indexRows ?? []) {
        const tableName = String(rowField(row, 'table_name') ?? '');
        if (!tableName) {
          continue;
        }
        const bucket = indexRowsByTable.get(tableName) ?? [];
        bucket.push(row);
        indexRowsByTable.set(tableName, bucket);
      }
      for (const [tableName, rows] of indexRowsByTable) {
        const structure = ensure(tableName);
        structure.indexes = this.groupIndexes(rows);
        structure.primaryKeyColumns = extractMysqlPrimaryKeyColumns(rows, (row, field) =>
          rowField(row as RowDataPacket, field)
        );
      }

      const fkRowsByTable = new Map<string, RowDataPacket[]>();
      for (const row of foreignKeyRows ?? []) {
        const tableName = String(rowField(row, 'table_name') ?? '');
        if (!tableName) {
          continue;
        }
        const bucket = fkRowsByTable.get(tableName) ?? [];
        bucket.push(row);
        fkRowsByTable.set(tableName, bucket);
      }
      for (const [tableName, rows] of fkRowsByTable) {
        ensure(tableName).foreignKeys = this.groupForeignKeys(rows);
      }

      return structures;
    } finally {
      await this.release(session);
    }
  }

  private groupIndexes(rows: RowDataPacket[]): TableStructure['indexes'] {
    const grouped = new Map<string, { columns: string[]; unique: boolean }>();
    for (const row of rows) {
      const name = String(rowField(row, 'index_name'));
      const current = grouped.get(name) ?? {
        columns: [],
        unique: Number(rowField(row, 'non_unique')) === 0
      };
      current.columns.push(String(rowField(row, 'column_name')));
      grouped.set(name, current);
    }
    return Array.from(grouped.entries()).map(([name, value]) => ({
      name,
      columns: value.columns,
      unique: value.unique,
      primary: name === 'PRIMARY'
    }));
  }

  private groupForeignKeys(rows: RowDataPacket[]): TableStructure['foreignKeys'] {
    const grouped = new Map<
      string,
      { columns: string[]; referencedTable: string; referencedColumns: string[] }
    >();
    for (const row of rows) {
      const name = String(rowField(row, 'constraint_name'));
      const current = grouped.get(name) ?? {
        columns: [],
        referencedTable: String(rowField(row, 'referenced_table_name')),
        referencedColumns: []
      };
      current.columns.push(String(rowField(row, 'column_name')));
      current.referencedColumns.push(String(rowField(row, 'referenced_column_name')));
      grouped.set(name, current);
    }
    return Array.from(grouped.entries()).map(([name, value]) => ({
      name,
      columns: value.columns,
      referencedTable: value.referencedTable,
      referencedColumns: value.referencedColumns
    }));
  }

  private async connect(options: DbConnectOptions): Promise<MysqlSession> {
    if (options.mysqlConnection && options.pooledDatabase === options.config.database) {
      const shared = options.mysqlConnection;
      return isMysqlPool(shared) ? { connection: shared, pool: shared } : { connection: shared };
    }

    const { config, password, timeoutMs = 30_000 } = options;
    const mysql = await import('mysql2/promise');
    const connection = await mysql.createConnection({
      host: config.host,
      port: config.port,
      database: config.database,
      user: config.username,
      password: password ?? '',
      ssl: resolveSslOptions(config),
      connectTimeout: timeoutMs
    });
    return { connection, ownedConnection: connection };
  }

  private async release(session: MysqlSession): Promise<void> {
    if (session.ownedConnection) {
      await session.ownedConnection.end();
    }
  }
}

function rowField(row: RowDataPacket, field: string): unknown {
  if (field in row) {
    return row[field];
  }
  const upper = field.toUpperCase();
  if (upper in row) {
    return row[upper];
  }
  const lower = field.toLowerCase();
  if (lower in row) {
    return row[lower];
  }
  return undefined;
}
