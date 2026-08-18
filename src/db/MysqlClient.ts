import type { DbClient, DbConnectOptions, SqlStatement } from './DbClient';
import { runSqlTransaction } from './sqlTransaction';
import mysql, { type Connection, type ResultSetHeader, type RowDataPacket } from 'mysql2/promise';
import { ensureSelectLimit } from './queryGuard';
import { extractMysqlPrimaryKeyColumns } from './primaryKeyColumns';
import type { QueryResult, TableStructure } from './types';
import { resolveSslOptions } from './sslOptions';

interface MysqlSession {
  connection: Connection;
  owned: boolean;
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
    const normalizedSql = stripTrailingSemicolon(sql);
    const safeSql = ensureSelectLimit(sql);
    const session = await this.connect(options);
    try {
      const totalCount = await this.tryGetTotalCount(session.connection, normalizedSql, params);
      const [rows, fields] = await session.connection.query(safeSql, params as any[]);
      const normalizedRows = Array.isArray(rows) ? (rows as Record<string, unknown>[]) : [];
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
        truncated: normalizedRows.length >= 1000,
        totalCount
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
      await runSqlTransaction(async (sql, params) => {
        if (params && params.length > 0) {
          await session.connection.execute(sql, params as any[]);
        } else {
          await session.connection.query(sql);
        }
      }, statements);
    } finally {
      await this.release(session);
    }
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

  async listTables(options: DbConnectOptions, database: string): Promise<string[]> {
    const session = await this.connect({
      ...options,
      config: { ...options.config, database }
    });
    try {
      const [rows] = await session.connection.query<RowDataPacket[]>(
        `SELECT table_name
         FROM information_schema.tables
         WHERE table_schema = ?
           AND table_type = 'BASE TABLE'
         ORDER BY table_name`,
        [database]
      );
      return rows.map((row) => String(rowField(row, 'table_name')));
    } finally {
      await this.release(session);
    }
  }

  async listColumns(
    options: DbConnectOptions,
    database: string,
    table: string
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
    table: string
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
    table: string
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
      const [columnRows] = await safeQuery(
        `SELECT column_name, data_type, is_nullable, column_default, column_comment
         FROM information_schema.columns
         WHERE table_schema = ?
           AND table_name = ?
         ORDER BY ordinal_position`,
        [database, table]
      );
      const [indexRows] = await safeQuery(
        `SELECT index_name, non_unique, column_name
         FROM information_schema.statistics
         WHERE table_schema = ?
           AND table_name = ?
         ORDER BY index_name, seq_in_index`,
        [database, table]
      );
      const [foreignKeyRows] = await safeQuery(
        `SELECT constraint_name, column_name, referenced_table_name, referenced_column_name
         FROM information_schema.key_column_usage
         WHERE table_schema = ?
           AND table_name = ?
           AND referenced_table_name IS NOT NULL
         ORDER BY constraint_name, ordinal_position`,
        [database, table]
      );
      const tableRows = await safeQuery(
        `SELECT engine, table_rows, data_length, index_length, table_collation, create_time, table_comment
         FROM information_schema.tables
         WHERE table_schema = ?
           AND table_name = ?
         LIMIT 1`,
        [database, table]
      );
      const ddlRows = await safeQuery(
        `SHOW CREATE TABLE \`${database.replace(/`/g, '``')}\`.\`${table.replace(/`/g, '``')}\``
      );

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
      return { connection: options.mysqlConnection, owned: false };
    }

    const { config, password, timeoutMs = 30_000 } = options;
    const connection = await mysql.createConnection({
      host: config.host,
      port: config.port,
      database: config.database,
      user: config.username,
      password: password ?? '',
      ssl: resolveSslOptions(config),
      connectTimeout: timeoutMs
    });
    return { connection, owned: true };
  }

  private async release(session: MysqlSession): Promise<void> {
    if (session.owned) {
      await session.connection.end();
    }
  }

  private async tryGetTotalCount(
    connection: Connection,
    sql: string,
    params: unknown[]
  ): Promise<number | undefined> {
    if (!sql || /\bLIMIT\s+\d+/i.test(sql) || /\bOFFSET\s+\d+/i.test(sql)) {
      return undefined;
    }

    try {
      const [rows] = await connection.query<RowDataPacket[]>(
        `SELECT COUNT(*) AS total_count FROM (${sql}) AS atdb_count`,
        params as any[]
      );
      return parseTotalCount(rows?.[0]?.total_count);
    } catch {
      return undefined;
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
