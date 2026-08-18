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
    try {
      const [columnRows, indexRows, foreignKeyRows] = await Promise.all([
        session.connection.query<RowDataPacket[]>(
          `SELECT column_name, data_type, is_nullable, column_default
           FROM information_schema.columns
           WHERE table_schema = ?
             AND table_name = ?
           ORDER BY ordinal_position`,
          [database, table]
        ),
        session.connection.query<RowDataPacket[]>(
          `SELECT index_name, non_unique, column_name
           FROM information_schema.statistics
           WHERE table_schema = ?
             AND table_name = ?
           ORDER BY index_name, seq_in_index`,
          [database, table]
        ),
        session.connection.query<RowDataPacket[]>(
          `SELECT constraint_name, column_name, referenced_table_name, referenced_column_name
           FROM information_schema.key_column_usage
           WHERE table_schema = ?
             AND table_name = ?
             AND referenced_table_name IS NOT NULL
           ORDER BY constraint_name, ordinal_position`,
          [database, table]
        )
      ]);

      return {
        columns: columnRows[0].map((row) => ({
          name: String(rowField(row, 'column_name')),
          dataType: String(rowField(row, 'data_type')),
          nullable: String(rowField(row, 'is_nullable')).toUpperCase() === 'YES',
          defaultValue:
            rowField(row, 'column_default') === null || rowField(row, 'column_default') === undefined
              ? undefined
              : String(rowField(row, 'column_default'))
        })),
        indexes: this.groupIndexes(indexRows[0]),
        foreignKeys: this.groupForeignKeys(foreignKeyRows[0]),
        primaryKeyColumns: extractMysqlPrimaryKeyColumns(indexRows[0] ?? [], (row, field) =>
          rowField(row as RowDataPacket, field)
        )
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
    if (!sql) {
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
